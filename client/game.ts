/** One match session: prediction, reconciliation, interpolation, and turning server events into sight and sound. */
import * as THREE from 'three';
import {
  type Quat,
  type V3,
  addScaled,
  clamp,
  dist,
  lerp,
  lerp3,
  lerpAngle,
  qSlerp,
  sub,
  viewDir,
  wrapAngle,
} from '../shared/math.ts';
import { DT, HEAD_R, INTERP_TICKS, PLAYER_R, ROUND_SECONDS, TICK_RATE } from '../shared/constants.ts';
import { buried, nextScoop, stashAt } from '../shared/dig.ts';
import { World, makeBox, rayCapsule, raySphere } from '../shared/world.ts';
import { MAT_PEN, type GameMap, type Mat } from '../shared/map.ts';
import { B, type Input, type MoveState, type StepFx, cloneMove, eyePos, newMove, zipNear } from '../shared/movement.ts';
import { reachProp } from '../shared/reach.ts';
import { type StepContext, stepPlayer } from '../shared/player.ts';
import { type ArmState, SLOTS, type Shot, WEAPONS, cloneArms, heldPose, newArms, useful } from '../shared/combat.ts';
import {
  PF,
  encodeInputs,
  quantInput,
  type Mode,
  type NetPlayer,
  type Phase,
  type PropState,
  type RosterEntry,
  type ServerMsg,
  type ShotHit,
  type Snapshot,
  type BotLevel,
} from '../shared/protocol.ts';
import { PROPS, type PropKind, propDef } from '../shared/props.ts';
import type { Actors, AudioSys, Environment, Sound, UI } from './api.ts';
import { Timers } from './timers.ts';
import type { Net } from './net.ts';
import type { Controls } from './input.ts';
const LABEL: Record<PropKind, string> = {
  crate: 'crate',
  crate_small: 'box',
  military: 'army crate',
  barrel: 'steel drum',
  barrel_red: 'fuel drum',
  wine_barrel: 'barrel',
  propane: 'propane tank',
  jerrycan: 'jerrycan',
  ladder: 'ladder',
  stepladder: 'stepladder',
  hay: 'hay bale',
  tyre: 'tyre',
  bucket: 'bucket',
  milk_crate: 'crate',
  cardboard: 'cardboard box',
  chair: 'chair',
  plank: 'plank',
  apple: 'apple',
  potato: 'potato',
  milk: 'milk',
  pie: 'pie',
  ammo: 'ammo tin',
  shovel: 'shovel',
  bomb: 'BOMB',
  grenade: 'grenade',
};
const matGroup = (m: Mat | string): 'wood' | 'metal' | 'brick' | 'glass' =>
  m === 'glass'
    ? 'glass'
    : m === 'metalroof' || m === 'iron' || m === 'metal' || m === 'car'
      ? 'metal'
      : m === 'brick' || m === 'plaster' || m === 'concrete' || m === 'stone' || m === 'shingle'
        ? 'brick'
        : 'wood';
interface Frame {
  seq: number;
  inp: Input;
  move: MoveState;
  arms: ArmState;
  busyHeld: PropKind | null;
}
interface PropTrack {
  state: PropState;
  buf: { t: number; p: V3; q: Quat }[];
}
export class Game {
  id: number;
  mode: Mode;
  code: string;
  phase: Phase = 'lobby';
  round = 0;
  score: [number, number] = [0, 0];
  winner = -1;
  endsTick = 0;
  roster = new Map<number, RosterEntry>();
  botsOn = false;
  /** Eating or restocking, by the server's clock. */
  private using: { from: number; ticks: number } | null = null;
  botLevel: BotLevel = 'medium';
  world: World;
  move: MoveState = newMove([0, 0, 0]);
  arms: ArmState = newArms();
  alive = false;
  hp = 100;
  held: PropKind | null = null;
  heldId = -1;
  heldHp = 1;
  hurt = 0;
  flash = 0;
  shake = 0;
  private prevMove: MoveState;
  private pending: Frame[] = [];
  private seq = 1;
  private acc = 0;
  private err: V3 = [0, 0, 0];
  private snaps: Snapshot[] = [];
  private offs: number[] = [];
  private off = NaN;
  private props = new Map<number, PropTrack>();
  private recoil = 0;
  private recoilV = 0;
  private stride = 0;
  private strides = new Map<number, number>();
  private eyeH = 1.66;
  private killerPos: V3 | null = null;
  private deadAt: V3 = [0, 1, 0];
  private lastCount = -1;
  private zipping = false;
  private propHp = new Map<number, number>();
  private specYaw = 0;
  private stepBob = 0;
  corrections = 0;
  private timers = new Timers();
  private net: Net;
  private env: Environment;
  private act: Actors;
  private snd: AudioSys;
  private ui: UI;
  private ctl: Controls;
  private map: GameMap;
  constructor(
    w: Extract<ServerMsg, { t: 'welcome' }>,
    o: { net: Net; env: Environment; act: Actors; snd: AudioSys; ui: UI; ctl: Controls; map: GameMap },
  ) {
    this.id = w.id;
    this.mode = w.mode;
    this.code = w.code;
    this.net = o.net;
    this.env = o.env;
    this.act = o.act;
    this.snd = o.snd;
    this.ui = o.ui;
    this.ctl = o.ctl;
    this.map = o.map;
    this.world = new World(o.map);
    this.prevMove = cloneMove(this.move);
  }
  private get stepContext(): StepContext {
    return { frozen: this.phase === 'countdown' || this.phase === 'lobby', held: this.held };
  }
  get team(): 0 | 1 {
    return this.roster.get(this.id)?.team ?? 0;
  }
  propStates(): [number, PropState][] {
    return [...this.props].map(([id, t]) => [id, t.state]);
  }
  get serverTick() {
    return (performance.now() / 1000) * TICK_RATE + (Number.isNaN(this.off) ? 0 : this.off);
  }
  get viewTick() {
    return this.serverTick - INTERP_TICKS;
  }
  // ------------------------------------------------------------ snapshots
  onSnap(s: Snapshot) {
    const o = s.tick - (performance.now() / 1000) * TICK_RATE;
    this.offs.push(o);
    if (this.offs.length > 90) this.offs.shift();
    const best = Math.max(...this.offs) - 0.6;
    if (Number.isNaN(this.off) || Math.abs(best - this.off) > 12) this.off = best;
    else this.off += clamp(best - this.off, -0.05, 0.05);
    this.snaps.push(s);
    if (this.snaps.length > 60) this.snaps.shift();
    for (const p of s.props) {
      const t = this.props.get(p.id);
      if (!t || t.state.holder >= 0) continue;
      const b = t.buf,
        l = b[b.length - 1];
      if (l && s.tick - l.t > 6 && dist(l.p, p.p) > 0.002) b.push({ t: s.tick - 2, p: l.p, q: l.q });
      b.push({ t: s.tick, p: p.p, q: p.q });
      if (b.length > 24) b.shift();
      t.state.p = p.p;
      t.state.q = p.q;
      const d = propDef(t.state.kind);
      if (t.state.kind !== 'grenade') this.world.props.set(p.id, makeBox(p.p, d.h, p.q, -1, p.id));
    }
    const me = s.players.find(p => p.id === this.id),
      was = this.alive;
    this.alive = !!(me && s.self && me.flags & PF.ALIVE);
    if (me) {
      this.hp = me.hp;
      this.held = me.heldKind;
      this.heldId = me.held;
    }
    if (!this.alive || !s.self) {
      this.pending.length = 0;
      if (was) {
        this.act.showView(false);
        this.held = null;
        this.heldId = -1;
      }
      return;
    }
    if (!was) {
      this.act.showView(true);
      this.pending.length = 0;
      this.move = cloneMove(s.self.move);
      this.prevMove = cloneMove(this.move);
      this.arms = cloneArms(s.self.arms);
      this.err = [0, 0, 0];
      return;
    }
    let i = 0;
    while (i < this.pending.length && this.pending[i].seq < s.ack) i++;
    const f = this.pending[i];
    if (i) this.pending.splice(0, i);
    if (!f || f.seq !== s.ack) {
      if (s.ack > 0 && !this.pending.length) this.accept(s);
      return;
    }
    const a = s.self.move,
      dp = dist(f.move.p, a.p),
      dv = dist(f.move.v, a.v),
      sameArms =
        f.arms.slot === s.self.arms.slot &&
        f.arms.ammo[f.arms.slot] === s.self.arms.ammo[f.arms.slot] &&
        f.arms.reload > 0 === s.self.arms.reload > 0;
    if (dp > 0.004 || dv > 0.05 || f.move.zip !== a.zip || !sameArms) {
      this.accept(s);
      if (dp > 0.004) this.corrections++;
    } else {
      this.pending.shift();
    }
  }
  /** Rewind to the server's state and replay unacknowledged inputs. The visual error is bled off smoothly. */
  private accept(s: Snapshot) {
    const before = this.move.p,
      m = cloneMove(s.self!.move),
      a = cloneArms(s.self!.arms);
    if (this.pending[0]?.seq === s.ack) this.pending.shift();
    for (const f of this.pending) {
      stepPlayer({ move: m, arms: a }, f.inp, this.world, this.stepContext);
      f.move = cloneMove(m);
      f.arms = cloneArms(a);
    }
    const d = sub(before, m.p);
    this.move = m;
    this.arms = a;
    const l = Math.hypot(...d);
    if (l < 2.5) {
      this.err = [this.err[0] + d[0], this.err[1] + d[1], this.err[2] + d[2]];
      this.prevMove = { ...cloneMove(this.prevMove), p: sub(this.prevMove.p, d) };
    } else {
      this.err = [0, 0, 0];
      this.prevMove = cloneMove(m);
    }
  }
  // ------------------------------------------------------------ fixed step
  private tick() {
    const b = this.ctl.sample();
    const inp = quantInput({
      seq: this.seq++,
      buttons: b,
      yaw: this.ctl.yaw,
      pitch: clamp(this.ctl.pitch + this.recoil, -1.55, 1.55),
      slot: this.ctl.slot,
    });
    this.prevMove = cloneMove(this.move);
    const slot0 = this.arms.slot,
      rel0 = this.arms.reload,
      prevB = this.arms.prev,
      busy = !!this.held || this.move.climbing || this.move.zip >= 0;
    const { fx, shot, action, kick, inp: used } = stepPlayer(this, inp, this.world, this.stepContext);
    this.pending.push({
      seq: inp.seq,
      inp,
      move: cloneMove(this.move),
      arms: cloneArms(this.arms),
      busyHeld: this.held,
    });
    if (this.pending.length > 120) this.pending.shift();
    this.net.sendInputs(
      encodeInputs(
        Math.max(0, this.viewTick),
        this.pending.slice(-4).map(f => f.inp),
      ),
    );
    if (this.arms.slot !== slot0) this.snd.play('swap');
    if (this.arms.reload > 0 && rel0 === 0) this.snd.play('reload');
    const down = used.buttons & ~prevB;
    if (
      down & B.FIRE &&
      !busy &&
      !shot &&
      WEAPONS[SLOTS[this.arms.slot]].mag > 0 &&
      this.arms.ammo[this.arms.slot] === 0 &&
      rel0 === 0
    )
      this.snd.play('empty');
    if (kick) {
      this.act.viewKick();
      this.snd.play('kick');
    }
    if (action === 'throw') this.act.viewThrow();
    this.moveFx(fx);
    if (shot) this.ownShot(shot);
  }
  private moveFx(fx: StepFx) {
    if (fx.jumped) this.snd.play('jump');
    if (fx.landed > 3) {
      this.snd.play('land', undefined, clamp(fx.landed / 10, 0.3, 1));
      this.stepBob = -clamp(fx.landed * 0.012, 0, 0.16);
    }
    if (fx.slid) this.snd.play('slide');
    if (this.move.zip >= 0 !== this.zipping) {
      this.zipping = !this.zipping;
      this.snd.loop('zip', this.zipping);
      if (this.zipping) this.snd.play('zip');
    }
    const sp = Math.hypot(this.move.v[0], this.move.v[2]);
    if ((this.move.grounded && this.move.slide <= 0) || this.move.climbing) {
      this.stride += (this.move.climbing ? Math.abs(this.move.v[1]) : sp) * DT;
      if (this.stride > (sp > 6 ? 2.3 : 1.8)) {
        this.stride = 0;
        this.snd.play(this.surface(this.move.p), undefined, this.move.h < 1.5 ? 0.25 : sp > 6 ? 0.8 : 0.5);
      }
    }
  }
  private surface(p: V3): Sound {
    const h = this.world.raycast([p[0], p[1] + 0.3, p[2]], [0, -1, 0], 0.7);
    if (!h || (h.piece < 0 && h.prop < 0)) return 'step_grass';
    if (h.piece >= 0) {
      const g = matGroup(this.world.piece(h.piece).mat);
      return g === 'brick' || g === 'metal' ? 'step_stone' : 'step_wood';
    }
    return 'step_wood';
  }
  private ownShot(s: Shot) {
    const w = WEAPONS[s.weapon];
    this.act.viewFire(s.weapon);
    this.snd.play(s.weapon);
    if (s.weapon === 'grenade') return;
    this.recoilV += w.kick * (1 - 0.45 * this.arms.ads) * 14;
    this.ctl.yaw += (Math.random() - 0.5) * w.kick * 0.5;
    this.shake = Math.max(this.shake, w.kick * 5);
    const ends: V3[] = [],
      hits: ShotHit[] = [];
    for (const d of s.dirs) {
      const r = this.traceLocal(s.o, d, w.range);
      ends.push(r.end);
      hits.push(...r.hits);
    }
    if (s.weapon !== 'hatchet') this.act.shotFx(s.weapon, null, ends, hits, h => this.hitMat(h));
    else if (hits.length) this.act.shotFx(s.weapon, null, [], hits, h => this.hitMat(h));
    this.impacts(hits);
  }
  private traceLocal(o: V3, d: V3, range: number): { end: V3; hits: ShotHit[] } {
    let max = range;
    const hits: ShotHit[] = [];
    for (const p of this.remote) {
      const t =
        raySphere(o, d, max, [p.p[0], p.p[1] + p.h - HEAD_R, p.p[2]], HEAD_R) ??
        rayCapsule(o, d, max, p.p[0], p.p[2], p.p[1], p.p[1] + p.h - 0.2, PLAYER_R);
      if (t !== null) max = t;
    }
    const passed = new Set<number>();
    for (let k = 0; k < 2; k++) {
      const h = this.world.raycast(
        o,
        d,
        max,
        b => (b.piece >= 0 && passed.has(b.piece)) || (b.piece >= 0 && this.world.piece(b.piece).mat === 'invisible'),
      );
      if (!h) return { end: addScaled(o, d, max), hits };
      const at = addScaled(o, d, h.t);
      hits.push({
        p: at,
        n: h.n,
        on: h.piece >= 0 ? 'piece' : h.prop >= 0 ? 'prop' : 'ground',
        id: Math.max(h.piece, h.prop),
      });
      if (h.piece < 0 || k || MAT_PEN[this.world.piece(h.piece).mat] === 0) return { end: at, hits };
      passed.add(h.piece);
    }
    return { end: addScaled(o, d, max), hits };
  }
  private hitMat(h: ShotHit): string {
    return h.on === 'piece'
      ? (this.world.piece(h.id)?.mat ?? 'wood')
      : h.on === 'prop'
        ? PROPS[this.props.get(h.id)?.state.kind ?? 'crate'].mat
        : h.on;
  }
  private impacts(hits: ShotHit[]) {
    for (const h of hits) {
      if (h.on === 'player') continue;
      const m = this.hitMat(h);
      if (h.on === 'piece') this.env.damageDecal(h.p, h.n, m as Mat, 0.05, h.id);
      else if (h.on === 'ground') this.env.damageDecal(h.p, h.n, 'ground', 0.06);
      if (Math.random() < 0.35) this.snd.play(matGroup(m) === 'metal' ? 'ricochet' : 'thud', h.p, 0.25);
    }
  }
  // ------------------------------------------------------------ server events
  onMsg(m: ServerMsg) {
    switch (m.t) {
      case 'welcome':
      case 'error':
        break; // handled by main.ts, which owns the session
      case 'rtc':
      case 'pong':
        break; // consumed by net.ts
      case 'roster':
        this.roster = new Map(m.players.map(p => [p.id, p]));
        this.botsOn = m.bots;
        this.botLevel = m.level;
        if (this.phase === 'lobby') this.ui.lobby(this.code, this.mode, m.players, this.id, m.bots, m.level);
        break;
      case 'phase': {
        const old = this.phase;
        this.phase = m.phase;
        this.round = m.round;
        this.score = m.score;
        this.endsTick = m.endsTick;
        this.winner = m.winner;
        this.lastCount = -1;
        if (m.phase === 'lobby') {
          this.ctl.release();
          this.act.showView(false);
          this.act.updatePlayers([], this.roster, 0, 0.016); // no bodies or name tags behind the lobby
          this.act.respawnAll();
          this.ui.lobby(this.code, this.mode, [...this.roster.values()], this.id, this.botsOn, this.botLevel);
        } else if (m.phase === 'matchEnd') {
          this.ui.matchEnd(m.winner === this.team, [...this.roster.values()], m.score, this.team);
          this.snd.play(m.winner === this.team ? 'round_win' : 'round_lose');
        } else {
          if (old === 'lobby' || old === 'matchEnd') this.ui.game();
          this.ui.phase(m.phase, m.round, m.score, m.winner, this.team);
          if (m.phase === 'live') this.snd.play('round_start');
          if (m.phase === 'roundEnd') this.snd.play(m.winner === this.team ? 'round_win' : 'round_lose');
        }
        break;
      }
      case 'sync':
        this.world.reset();
        for (const i of m.world.dead) this.world.alive[i] = 0;
        this.env.resetPieces(m.world.dead);
        this.props.clear();
        this.propHp.clear();
        this.act.respawnAll();
        this.act.syncProps(m.world.props);
        for (const p of m.world.props) this.track(p);
        this.world.holes = m.world.holes;
        this.env.dig(m.world.holes);
        this.act.dig(m.world.holes);
        this.killerPos = null;
        break;
      case 'spawn':
        if (m.id === this.id) {
          this.ctl.yaw = m.yaw;
          this.ctl.pitch = 0;
          this.ctl.slot = 0;
          this.hurt = this.recoil = this.recoilV = 0;
          this.killerPos = null;
        }
        break;
      case 'shot': {
        if (m.id === this.id) break;
        const own = this.remote.find(p => p.id === m.id),
          from: V3 = own
            ? addScaled([own.p[0], own.p[1] + own.h - 0.3, own.p[2]], viewDir(own.yaw, own.pitch), 0.75)
            : m.o;
        this.act.shotFx(m.w, from, m.ends, m.hits, h => this.hitMat(h));
        this.snd.play(m.w, from);
        this.impacts(m.hits);
        this.whiz(from, m.ends);
        break;
      }
      case 'hurt':
        if (m.id === this.id) {
          this.hurt = clamp(this.hurt + m.dmg / 45, 0.25, 1);
          this.shake = Math.max(this.shake, 0.25);
          this.snd.play('hurt');
          const d = sub(m.from, this.move.p);
          this.ui.damageFrom(-wrapAngle(Math.atan2(-d[0], -d[2]) - this.ctl.yaw));
        } else if (m.by === this.id) {
          this.ui.hitEnemy(m.id, m.dmg, m.head, m.hp <= 0);
          this.snd.play(m.head ? 'headshot' : 'hit');
        }
        break;
      case 'die': {
        const k = this.roster.get(m.by),
          v = this.roster.get(m.id);
        this.ui.kill(
          k && m.by !== m.id ? k.name : '',
          v?.name ?? '?',
          m.cause,
          m.head,
          k?.team ?? -1,
          m.by === this.id || m.id === this.id,
        );
        if (m.id === this.id) {
          this.deadAt = eyePos(this.move);
          this.killerPos = this.remote.find(p => p.id === m.by)?.p ?? null;
          this.snd.play('die');
          this.snd.loop('zip', false);
          this.zipping = false;
          this.specYaw = this.ctl.yaw;
        } else {
          this.act.killPlayer(m.id, m.dir);
          if (m.by === this.id) this.snd.play('kill');
        }
        break;
      }
      case 'break': {
        for (const i of m.ids) this.world.alive[i] = 0;
        this.env.breakPieces(m.ids, m.at, m.power);
        const kinds = new Set(m.ids.map(i => matGroup(this.world.piece(i).mat)));
        for (const g of kinds) this.snd.play(`break_${g}` as Sound, m.at, clamp(0.5 + m.ids.length * 0.05, 0, 1));
        break;
      }
      case 'fall': {
        for (const i of m.ids) this.world.alive[i] = 0;
        this.env.fallPieces(m.ids);
        if (m.ids.length) {
          const p = this.world.piece(m.ids[0]);
          this.snd.play(`break_${matGroup(p.mat)}` as Sound, p.p);
          this.act.dust(p.p, clamp(m.ids.length / 20, 0.2, 1));
        }
        break;
      }
      case 'prop+':
        this.track(m.prop);
        this.act.addProp(m.prop);
        break;
      case 'prop-': {
        const t = this.props.get(m.id);
        if (t && m.broken) {
          const g = propDef(t.state.kind).mat;
          this.snd.play(g === 'metal' ? 'break_metal' : 'break_wood', t.state.p, 0.7);
        }
        this.act.removeProp(m.id, m.broken);
        this.props.delete(m.id);
        this.world.props.delete(m.id);
        break;
      }
      case 'hold': {
        const t = this.props.get(m.prop);
        if (t) {
          t.state.holder = m.id;
          t.buf.length = 0;
        }
        this.world.props.delete(m.prop);
        if (m.id === this.id) {
          this.heldHp = 1;
          this.snd.play('pickup');
        }
        break;
      }
      case 'unhold': {
        const t = this.props.get(m.prop);
        if (t) {
          t.state.holder = -1;
          t.state.p = m.p;
          t.state.q = m.q;
          t.buf = [{ t: this.serverTick, p: m.p, q: m.q }];
        }
        if (m.how === 'throw') this.snd.play('throw', m.id === this.id ? undefined : m.p);
        break;
      }
      case 'use': {
        const kind = this.props.get(m.prop)?.state.kind,
          at = m.id === this.id ? undefined : this.remote.find(p => p.id === m.id)?.p;
        if (m.id === this.id) this.using = { from: this.serverTick, ticks: m.ticks };
        else if (!at) break;
        this.snd.play(kind === 'shovel' ? 'dig' : kind === 'ammo' ? 'reload' : kind === 'milk' ? 'drink' : 'eat', at);
        break;
      }
      case 'dig':
        this.world.holes[m.i] = m.hole;
        this.env.dig(this.world.holes, m.hole);
        this.act.dig(this.world.holes, m.hole);
        break;
      case 'boom': {
        this.act.explosion(m.at, m.r, m.kind);
        this.env.scorch(m.at, m.r * 0.45);
        this.snd.play('boom', m.at);
        const d = dist(m.at, eyePos(this.move));
        this.shake = Math.max(this.shake, clamp(1.6 - d / (m.r * 3.5), 0, 1));
        this.flash = Math.max(this.flash, clamp(1 - d / (m.r * 1.6), 0, 0.9));
        break;
      }
      case 'arm':
        this.act.armProp(m.prop, m.fuse);
        {
          const t = this.props.get(m.prop);
          if (t?.state.kind === 'bomb')
            for (let i = 0; i < m.fuse * 2; i++)
              this.timers.after(i * 500, () => {
                const c = this.props.get(m.prop);
                if (c) this.snd.play('beep', c.state.p);
              });
        }
        break;
      case 'thud':
        this.snd.play('thud', m.at, m.power);
        if (m.power > 0.4) this.act.dust(m.at, m.power * 0.4);
        break;
      case 'kick':
        if (m.id !== this.id) {
          const p = this.remote.find(x => x.id === m.id);
          if (p) this.snd.play('kick', p.p);
        }
        break;
    }
  }
  private whiz(from: V3, ends: V3[]) {
    const e = eyePos(this.move);
    for (const b of ends) {
      const ab = sub(b, from),
        L = Math.hypot(...ab);
      if (L < 3) continue;
      const t = clamp(((e[0] - from[0]) * ab[0] + (e[1] - from[1]) * ab[1] + (e[2] - from[2]) * ab[2]) / (L * L), 0, 1),
        c = lerp3(from, b, t);
      if (t > 0.1 && t < 0.98 && dist(c, e) < 1.6) {
        this.snd.play('ricochet', c, 0.5);
        return;
      }
    }
  }
  private track(p: PropState) {
    this.props.set(p.id, { state: { ...p }, buf: [{ t: this.serverTick - 10, p: p.p, q: p.q }] });
    const d = propDef(p.kind);
    if (p.holder < 0 && p.kind !== 'grenade') this.world.props.set(p.id, makeBox(p.p, d.h, p.q, -1, p.id));
  }
  // ------------------------------------------------------------ frame
  remote: NetPlayer[] = [];
  private interp() {
    const t = this.viewTick;
    let i = this.snaps.length - 1;
    while (i > 0 && this.snaps[i].tick > t) i--;
    const a = this.snaps[i],
      b = this.snaps[i + 1];
    this.remote = [];
    if (a)
      for (const p of a.players) {
        if (p.id === this.id || !(p.flags & PF.ALIVE)) continue;
        const q = b?.players.find(x => x.id === p.id);
        if (!q) {
          const e = clamp((t - a.tick) / TICK_RATE, 0, b ? 0 : 0.1);
          this.remote.push({ ...p, p: addScaled(p.p, p.v, e) });
          continue;
        }
        const k = clamp((t - a.tick) / (b.tick - a.tick), 0, 1);
        this.remote.push({
          ...(k > 0.5 ? q : p),
          p: dist(p.p, q.p) > 4 ? q.p : lerp3(p.p, q.p, k),
          v: lerp3(p.v, q.v, k),
          yaw: lerpAngle(p.yaw, q.yaw, k),
          pitch: lerp(p.pitch, q.pitch, k),
          h: lerp(p.h, q.h, k),
        });
      }
    for (const [id, tr] of this.props) {
      if (tr.state.holder >= 0) {
        const h = tr.state.holder === this.id ? null : this.remote.find(p => p.id === tr.state.holder);
        if (h) {
          const hp = heldPose(tr.state.kind, h, h.yaw, h.pitch);
          this.act.poseProp(id, hp.p, hp.q);
        }
        continue;
      }
      const B2 = tr.buf;
      if (!B2.length) continue;
      let k = B2.length - 1;
      while (k > 0 && B2[k].t > t) k--;
      const x = B2[k],
        y = B2[k + 1];
      if (y && t > x.t) {
        const u = clamp((t - x.t) / (y.t - x.t), 0, 1);
        this.act.poseProp(id, lerp3(x.p, y.p, u), qSlerp(x.q, y.q, u));
      } else this.act.poseProp(id, x.p, x.q);
    }
  }
  frame(dt: number) {
    if (this.alive) {
      this.acc = Math.min(this.acc + dt, 0.25);
      while (this.acc >= DT) {
        this.acc -= DT;
        this.tick();
      }
    } else {
      this.acc = 0;
      this.ctl.crouch = this.ctl.sprint = false;
      this.ctl.sample();
    }
    // Digging leaves the shovel in the hands, unlike everything that is used up.
    if (!this.held || (this.using && propDef(this.held).use?.dig && this.usingFor() === 1)) this.using = null;
    this.interp();
    for (const p of this.remote) {
      const s = Math.hypot(p.v[0], p.v[2]);
      if (p.flags & PF.GROUND && s > 1.5 && !(p.flags & PF.SLIDE)) {
        const d = (this.strides.get(p.id) ?? 0) + s * dt;
        if (d > (s > 6 ? 2.3 : 1.8)) {
          this.strides.set(p.id, 0);
          this.snd.play(this.surface(p.p), p.p, p.h < 1.5 ? 0.25 : 0.9);
        } else this.strides.set(p.id, d);
      }
    }
    this.recoilV += (-this.recoil * 190 - this.recoilV * 21) * dt;
    this.recoil = Math.max(-0.01, this.recoil + this.recoilV * dt); // spring returns to aim
    this.hurt = Math.max(0, this.hurt - dt * 0.9);
    this.flash = Math.max(0, this.flash - dt * 1.1);
    this.shake = Math.max(0, this.shake - dt * 2.4);
    this.stepBob *= Math.exp(-9 * dt);
    const e = Math.exp(-14 * dt);
    this.err = [this.err[0] * e, this.err[1] * e, this.err[2] * e];
    const cam = this.env.camera,
      c = this.ctl,
      w = WEAPONS[SLOTS[this.arms.slot]],
      ads = this.held ? 0 : this.arms.ads;
    c.adsAmt = ads;
    c.zoom = w.zoom;
    const n = performance.now() / 1000,
      sh = this.shake * this.shake * 0.05,
      sx = Math.sin(n * 71) * sh,
      sy = Math.sin(n * 83 + 2) * sh;
    let eye: V3,
      spect: string | null = null;
    if (this.alive || !this.snaps.length) {
      const k = this.acc / DT,
        p = lerp3(this.prevMove.p, this.move.p, k);
      this.eyeH = lerp(this.prevMove.h, this.move.h, k);
      eye = [p[0] + this.err[0], p[1] + this.err[1] + this.eyeH - 0.14 + this.stepBob, p[2] + this.err[2]];
      cam.position.set(...eye);
      cam.rotation.set(
        clamp(c.pitch + this.recoil, -1.56, 1.56) + sy,
        c.yaw + sx,
        this.move.slide > 0 ? 0.035 : 0,
        'YXZ',
      );
      if (this.held && this.heldId >= 0) {
        const hp = heldPose(
          this.held,
          { p: [eye[0], eye[1] + 0.14 - this.eyeH, eye[2]], h: this.eyeH },
          c.yaw,
          c.pitch,
        );
        this.act.poseProp(this.heldId, hp.p, hp.q);
      }
    } else {
      // dead: look at whoever got you, then follow a living teammate
      const mate = this.remote.find(p => this.roster.get(p.id)?.team === this.team);
      const tgt: V3 = mate ? [mate.p[0], mate.p[1] + 1.7, mate.p[2]] : this.deadAt;
      if (mate) {
        spect = this.roster.get(mate.id)?.name ?? null;
        this.specYaw = lerpAngle(this.specYaw, mate.yaw, 1 - Math.exp(-6 * dt));
      } else if (this.killerPos) {
        const d = sub(this.killerPos, this.deadAt);
        this.specYaw = lerpAngle(this.specYaw, Math.atan2(-d[0], -d[2]), 1 - Math.exp(-3 * dt));
      }
      const back = viewDir(this.specYaw, -0.18),
        h = this.world.raycast(tgt, [-back[0], -back[1], -back[2]], 3);
      eye = addScaled(tgt, back, -(h ? Math.max(0.2, h.t - 0.25) : 3));
      cam.position.set(...eye);
      cam.rotation.set(-0.18, this.specYaw, 0, 'YXZ');
    }
    const scoped = this.arms.slot === 0 && ads > 0.92 && this.alive && !this.held;
    const base = c.settings.verticalFovDeg,
      sp = Math.hypot(this.move.v[0], this.move.v[2]);
    const hf = THREE.MathUtils.degToRad(base + (sp > 6 ? (sp - 6) * 1.6 : 0)),
      z = 1 + (w.zoom * (scoped ? 1.25 : 1) - 1) * ads,
      vf = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hf / 2) / z));
    if (Math.abs(vf - cam.fov) > 0.01) {
      cam.fov = vf;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    this.snd.listener(eye, cam.rotation.y, cam.rotation.x);
    this.act.updatePlayers(this.remote, this.roster, this.team, dt);
    this.act.updateView(
      {
        weapon: SLOTS[this.arms.slot],
        ads,
        reload: this.arms.reload,
        reloadTotal: w.reload,
        swap: this.arms.swap,
        speed: sp,
        grounded: this.move.grounded,
        crouch: this.move.h < 1.5,
        sprint: sp > 6 && this.move.grounded,
        zip: this.move.zip >= 0,
        climbing: this.move.climbing,
        held: this.held,
        heldId: this.heldId,
        lookDX: c.dx,
        lookDY: c.dy,
        velY: this.move.v[1],
        using: this.usingFor(),
      },
      dt,
    );
    c.dx = c.dy = 0;
    this.act.update(dt, cam);
    this.env.render(dt, { hurt: this.hurt, flash: this.flash, ads });
    this.hud(scoped, spect);
  }
  private hud(scoped: boolean, spectating: string | null) {
    const aim = this.aimProp();
    this.act.highlight(aim);
    const zip = this.alive && this.move.zip < 0 && zipNear(this.world, this.move);
    let prompt: string | null = null;
    if (this.alive) {
      if (this.held)
        // the carry panel lists the other controls
        prompt = this.held === 'shovel' && !this.using && this.digsStash() ? 'R  Dig up what is buried here' : null;
      else if (this.move.zip >= 0) prompt = 'SPACE  Let go';
      else if (zip) prompt = 'E  Ride zip line';
      else if (aim !== null) prompt = `E  Pick up ${LABEL[this.props.get(aim)!.state.kind]}`;
      else if (this.overStash(this.move.p[0], this.move.p[2], 1.3))
        prompt = 'Something is buried here. You need a shovel';
    }
    const w = WEAPONS[SLOTS[this.arms.slot]],
      left = this.phase === 'live' ? clamp((this.endsTick - this.serverTick) / TICK_RATE, 0, ROUND_SECONDS) : 0,
      al: [number, number] = [0, 0];
    const last = this.snaps[this.snaps.length - 1];
    for (const p of last?.players ?? []) if (p.flags & PF.ALIVE) al[this.roster.get(p.id)?.team ?? 0]++;
    if (this.phase === 'countdown') {
      const n = Math.ceil((this.endsTick - this.serverTick) / TICK_RATE);
      if (n !== this.lastCount && n >= 0) {
        this.lastCount = n;
        this.ui.countdown(n);
        if (n > 0) this.snd.play('countdown');
      }
    }
    const moving = Math.hypot(this.move.v[0], this.move.v[2]) / 7;
    this.ui.hud({
      hp: this.alive ? this.hp : 0,
      weapon: SLOTS[this.arms.slot],
      ammo: this.arms.ammo[this.arms.slot],
      reserve: this.arms.reserve[this.arms.slot],
      left: this.arms.ammo.map((n, i) => n + this.arms.reserve[i]),
      spread:
        (w.hip + (w.ads - w.hip) * this.arms.ads) * (1 + (this.move.grounded ? 0.5 * moving : 1.4)) +
        this.arms.bloom * 0.012,
      ads: this.arms.ads,
      reload: this.arms.reload > 0 ? 1 - this.arms.reload / w.reload : 0,
      score: this.score,
      myTeam: this.team,
      round: this.round,
      timeLeft: left,
      alive: al,
      prompt,
      held: this.held,
      heldHp: this.heldHp,
      using: this.usingFor(),
      useful: !!this.held && this.canUse(this.held),
      yaw: this.ctl.yaw,
      scoped,
      spectating,
    });
    this.ui.scoreboard(this.ctl.tab, [...this.roster.values()], this.score, this.team);
  }
  private overStash(x: number, z: number, r?: number) {
    const s = stashAt(this.map.stashes, x, z, r);
    return !!s && buried(this.world.holes, s);
  }
  private digsStash() {
    const s = nextScoop(this.world, this.move, this.ctl.yaw, this.ctl.pitch);
    return !!s && this.overStash(s.hole.x, s.hole.z);
  }
  private canUse(kind: PropKind) {
    if (propDef(kind).use?.dig) return !!nextScoop(this.world, this.move, this.ctl.yaw, this.ctl.pitch);
    return useful(kind, this.hp, this.arms);
  }
  /** 0 = not using what is carried, 1 = just used up. */
  private usingFor() {
    return this.using ? clamp((this.serverTick - this.using.from) / this.using.ticks, 0.001, 1) : 0;
  }
  private aimProp(): number | null {
    if (!this.alive || this.held || this.move.zip >= 0) return null;
    const seen = [...this.props.values()].map(t => t.state),
      d = viewDir(this.ctl.yaw, this.ctl.pitch);
    return reachProp(this.world, eyePos(this.move), d, seen, x => x.holder < 0)?.id ?? null;
  }
  dispose() {
    this.timers.dispose();
    this.snd.loop('zip', false);
    this.act.showView(false);
    this.act.syncProps([]);
    this.act.updatePlayers([], this.roster, 0, 0.016);
    this.act.respawnAll();
    this.env.resetPieces([]);
  }
}
