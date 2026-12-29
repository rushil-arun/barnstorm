/** Scripted player for playtests in development builds. Drives the real input path; available as window.__bs.drive. */
import { B, eyePos } from '../../shared/movement.ts';
import type { BotLevel, ClientMsg, Mode } from '../../shared/protocol.ts';
import type { V3 } from '../../shared/math.ts';
import type { Game } from '../game.ts';
import type { Controls } from '../input.ts';
import type { Environment } from '../api.ts';
import { Timers } from '../timers.ts';
export interface Handle {
  readonly game: Game | null;
  readonly ctl: Controls;
  readonly env: Environment;
  join(how: 'create' | 'practice', mode: Mode, name: string, code?: string, level?: BotLevel): Promise<void>;
  leave(): void;
}
/** Without a graphics card, preparing the first picture can block the page for many seconds. */
const SETUP_MS = 30_000;
export class Driver {
  readonly B = B;
  private timers = new Timers();
  private buttons = 0;
  private bs: Handle;
  private dummies: WebSocket[] = [];
  private draw: Environment['render'];
  private wanted: (() => void) | null = null;
  constructor(bs: Handle) {
    this.bs = bs;
    this.draw = bs.env.render.bind(bs.env);
    const real = bs.ctl.sample.bind(bs.ctl);
    bs.ctl.sample = () => real() | this.buttons;
  }
  /**
   * For computers without a graphics card, where one frame takes seconds: the match keeps running at full speed and
   * nothing is drawn until frame() asks for it.
   */
  drawOnDemand() {
    this.bs.env.render = (dt, fx) => {
      const done = this.wanted;
      this.wanted = null;
      if (!done) return;
      this.draw(dt, fx);
      done();
    };
  }
  /** Draws one frame while drawing is on demand. */
  frame() {
    return new Promise<void>(ok => (this.wanted = ok));
  }
  /** Back to the menu, so the next match starts on an undamaged map. */
  leave() {
    this.buttons = 0;
    for (const ws of this.dummies.splice(0)) ws.close();
    this.bs.leave();
  }
  private get g(): Game {
    const g = this.bs.game;
    if (!g) throw new Error('not in a match');
    return g;
  }
  async until(ok: () => boolean, ms: number, what: string) {
    const end = performance.now() + ms;
    while (!ok()) {
      if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
      await this.timers.sleep(16);
    }
  }
  /** A live 1v1 whose opponent stands still, so physics can be tested in peace. */
  async sandbox() {
    await this.bs.join('create', 1, 'Tester');
    await this.until(() => this.bs.game !== null, SETUP_MS, 'room');
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    this.dummies.push(ws);
    const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
    ws.onopen = () => send({ t: 'join', name: 'Dummy', mode: 1, how: 'code', code: this.g.code });
    await this.until(() => this.g.roster.size === 2, SETUP_MS, 'second player');
    send({ t: 'ready', ready: true });
    this.start();
    await this.until(() => this.g.phase === 'live' && this.g.alive, SETUP_MS, 'live round');
    return this.state();
  }
  private start() {
    const start = [...document.querySelectorAll('button')].find(b => b.offsetParent && /^start/i.test(b.textContent));
    if (!start) throw new Error('no start button in the lobby');
    start.click();
  }
  practice(mode: Mode) {
    return this.bs.join('practice', mode, 'Tester', undefined, 'hard');
  }
  hold(buttons: number) {
    this.buttons = buttons;
  }
  async press(buttons: number, ms = 60) {
    const before = this.buttons;
    this.buttons = before | buttons;
    await this.timers.sleep(ms);
    this.buttons = before;
    await this.timers.sleep(50);
  }
  wait(ms: number) {
    return this.timers.sleep(ms);
  }
  aim(p: V3) {
    const e = eyePos(this.g.move),
      d = [p[0] - e[0], p[1] - e[1], p[2] - e[2]];
    this.bs.ctl.yaw = Math.atan2(-d[0], -d[2]);
    this.bs.ctl.pitch = Math.atan2(d[1], Math.hypot(d[0], d[2]));
  }
  prop(id: number): V3 | null {
    return this.g.world.props.get(id)?.p ?? null;
  }
  /** The id of the prop of this kind nearest to a point, or -1. */
  nearest(kind: string, [x, z]: [number, number]): number {
    let id = -1,
      best = Infinity;
    for (const [k, t] of this.g.propStates()) {
      const d = Math.hypot(t.p[0] - x, t.p[2] - z);
      if (t.kind === kind && d < best) {
        best = d;
        id = k;
      }
    }
    return id;
  }
  /** Walks through the given x,z points. Jumps when stuck; gives up after 12 s per point. */
  async go(points: [number, number][], stop = 0.5) {
    for (const [x, z] of points) {
      const end = performance.now() + 12000;
      let best = Infinity,
        bestAt = performance.now();
      for (;;) {
        const p = this.g.move.p,
          d = Math.hypot(x - p[0], z - p[2]),
          now = performance.now();
        if (d < stop) break;
        if (d < best - 0.1) {
          best = d;
          bestAt = now;
        }
        if (now > end || !this.g.alive) {
          this.buttons = 0;
          throw new Error(`stuck at ${p.map(v => v.toFixed(1)).join(',')} on the way to ${x},${z}`);
        }
        this.bs.ctl.yaw = Math.atan2(p[0] - x, p[2] - z);
        this.bs.ctl.pitch = 0;
        this.buttons = B.FWD | (d > 4 ? B.SPRINT : 0) | (now - bestAt > 300 ? B.JUMP : 0);
        await this.timers.sleep(16);
      }
    }
    this.buttons = 0;
    await this.timers.sleep(120);
    return this.state();
  }
  state() {
    const g = this.g,
      r = (n: number) => Math.round(n * 100) / 100;
    return JSON.stringify({
      phase: g.phase,
      score: g.score,
      alive: g.alive,
      hp: g.hp,
      p: g.move.p.map(r),
      held: g.held,
      zip: g.move.zip,
      climbing: g.move.climbing,
      broken: [...g.world.alive].filter(a => !a).length,
      props: g.world.props.size,
      corrections: g.corrections,
    });
  }
}
