/** Lobby + match flow for one room, and the bridge between connections and the Sim. */
import {
  COUNTDOWN_SECONDS,
  MATCH_END_SECONDS,
  ROUND_END_SECONDS,
  ROUND_SECONDS,
  ROUNDS_TO_WIN,
} from '../shared/constants.ts';
import {
  type BotLevel,
  type ClientMsg,
  type Mode,
  type NetPlayer,
  PF,
  type Phase,
  type RosterEntry,
  type ServerMsg,
  encodeSnapshot,
} from '../shared/protocol.ts';
import type { Input } from '../shared/movement.ts';
import { rng } from '../shared/math.ts';
import { MAP } from './structure.ts';
import { type Player, Sim, seconds } from './sim.ts';
import { Bot } from './bots.ts';

/** Transport seen from the room. Tests use a fake. */
export interface Conn {
  send(m: ServerMsg): void;
  sendFast(b: Uint8Array): void;
}
export interface Member {
  id: number;
  name: string;
  team: 0 | 1;
  ready: boolean;
  bot: Bot | null;
  conn: Conn | null;
  ping: number;
  player: Player;
}
const BOT_NAMES = ['Dusty', 'Clem', 'Maple', 'Hank', 'Juniper', 'Boone', 'Wren', 'Silas', 'Tilly', 'Amos'];
/** Everything random in a match derives from the room code, so any match can be replayed exactly. */
const seedOf = (code: string) => [...code].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
export class Room {
  private rand: () => number;
  code: string;
  mode: Mode;
  isPublic: boolean;
  practice: boolean;
  sim: Sim;
  members = new Map<number, Member>();
  host = -1;
  bots = false;
  level: BotLevel;
  phase: Phase = 'lobby';
  round = 0;
  score: [number, number] = [0, 0];
  ends = 0;
  winner: 0 | 1 | -1 = -1;
  emptySince = Date.now();
  private rosterDirty = false;
  private rosterAt = 0;
  private outbox: ServerMsg[] = [];
  constructor(code: string, mode: Mode, isPublic: boolean, practice = false, level: BotLevel = 'medium') {
    this.level = level;
    this.code = code;
    this.rand = rng(seedOf(code));
    this.mode = mode;
    this.isPublic = isPublic;
    this.practice = practice;
    this.sim = new Sim(m => this.outbox.push(m));
    this.sim.onDeath = () => {
      this.rosterDirty = true;
    };
    this.outbox = [];
    if (practice) this.bots = true;
  }
  dispose() {
    this.sim.dispose();
  }
  get humans() {
    return [...this.members.values()].filter(m => !m.bot);
  }
  get full() {
    return this.humans.length >= this.mode * 2;
  }
  private team(t: 0 | 1) {
    return [...this.members.values()].filter(m => m.team === t);
  }
  send(m: ServerMsg) {
    for (const x of this.members.values()) x.conn?.send(m);
  }
  private freeId() {
    for (let i = 0; ; i++) if (!this.members.has(i)) return i;
  }

  join(name: string, conn: Conn): Member | null {
    if (this.full) return null;
    const hum = (t: 0 | 1) => this.team(t).filter(m => !m.bot).length,
      t: 0 | 1 = hum(0) <= hum(1) ? 0 : 1;
    const seat = this.team(t);
    if (seat.length >= this.mode) {
      const b = seat.find(m => m.bot);
      if (b) this.drop(b.id);
      else return null;
    }
    const m = this.addMember(name, t, null, conn);
    if (this.host < 0) this.host = m.id;
    conn.send({ t: 'welcome', id: m.id, code: this.code, mode: this.mode, tick: this.sim.tick });
    this.fill();
    this.roster();
    conn.send(this.phaseMsg());
    if (this.phase !== 'lobby') conn.send({ t: 'sync', world: this.sim.sync() });
    // Only the first player starts practice. Friends who join between matches wait for the host.
    if (this.practice && this.round === 0) this.startMatch();
    else this.autoStart();
    return m;
  }
  private addMember(name: string, team: 0 | 1, bot: Bot | null, conn: Conn | null): Member {
    const id = this.freeId(),
      m: Member = { id, name, team, ready: !!bot, bot, conn, ping: 0, player: this.sim.addPlayer(id, team) };
    this.members.set(id, m);
    return m;
  }
  private drop(id: number) {
    this.sim.removePlayer(id);
    this.members.delete(id);
  }
  leave(id: number) {
    if (!this.members.has(id)) return;
    this.drop(id);
    const h = this.humans;
    if (this.host === id) this.host = h[0]?.id ?? -1;
    if (!h.length) {
      this.emptySince = Date.now();
      return;
    }
    this.fill();
    this.roster();
    if (this.phase !== 'lobby' && (!this.team(0).length || !this.team(1).length)) this.toLobby();
  }
  /** Keep bots topping up (or absent from) both teams. */
  private fill() {
    if (this.bots) {
      for (const t of [0, 1] as const)
        while (this.team(t).length < this.mode) {
          const used = new Set([...this.members.values()].map(m => m.name));
          this.addMember(BOT_NAMES.find(n => !used.has(n)) ?? 'Bot', t, new Bot(this.rand, this.level), null);
        }
    } else for (const m of [...this.members.values()]) if (m.bot) this.drop(m.id);
  }
  /** Hands a seat to the computer while its connection keeps watching (used by server/dev/bench.ts). */
  seatBot(id: number) {
    const m = this.members.get(id);
    if (m) m.bot = new Bot(this.rand, this.level);
  }
  private autoStart() {
    if (this.phase !== 'lobby') return;
    const h = this.humans;
    if (h.length === this.mode * 2 && ((this.isPublic && this.round === 0) || h.every(m => m.ready))) this.startMatch();
  }
  handle(id: number, msg: ClientMsg) {
    const m = this.members.get(id);
    if (!m) return;
    const lobby = this.phase === 'lobby';
    if (msg.t === 'ping') {
      m.ping = msg.rtt;
      this.rosterDirty = true;
      m.conn?.send({ t: 'pong', c: msg.c, tick: this.sim.tick });
    } else if (msg.t === 'team' && lobby && msg.team !== m.team) {
      const other = this.team(msg.team);
      if (other.length >= this.mode) {
        const b = other.find(x => x.bot);
        if (!b) return;
        this.drop(b.id);
      }
      m.team = m.player.team = msg.team;
      this.fill();
      this.roster();
    } else if (msg.t === 'ready' && lobby) {
      m.ready = msg.ready;
      this.roster();
      this.autoStart();
    } else if (msg.t === 'bots' && lobby && id === this.host) {
      this.bots = msg.on;
      this.level = msg.level;
      for (const x of this.members.values()) x.bot?.setLevel(this.level);
      this.fill();
      this.roster();
    } else if (msg.t === 'start' && lobby && id === this.host) {
      if (this.team(0).length && this.team(1).length) this.startMatch();
      else
        m.conn?.send({
          t: 'error',
          msg: 'Each team needs at least one player. Turn on bots or invite a friend.',
          fatal: false,
        });
    }
  }
  input(id: number, view: number, inputs: Input[]) {
    const m = this.members.get(id);
    if (m && Number.isFinite(view)) this.sim.pushInputs(m.player, view, inputs);
  }
  // ------------------------------------------------------------ match flow
  startMatch() {
    this.score = [0, 0];
    this.round = 0;
    for (const m of this.members.values()) {
      const p = m.player;
      p.kills = p.deaths = p.dmg = 0;
    }
    this.nextRound();
  }
  private nextRound() {
    this.round++;
    this.sim.live = false;
    this.sim.frozen = true;
    this.outbox = [];
    this.sim.reset();
    this.outbox = [];
    this.outbox.push({ t: 'sync', world: this.sim.sync() });
    for (const t of [0, 1] as const)
      this.team(t).forEach((m, i) => {
        const s = MAP.spawns[(t + this.round + 1) % 2][i % 3];
        this.sim.spawn(m.player, [...s.p], s.yaw);
        m.bot?.reset(s.yaw);
      });
    this.setPhase('countdown', COUNTDOWN_SECONDS);
    this.roster();
  }
  private setPhase(p: Phase, s: number, winner: 0 | 1 | -1 = -1) {
    this.phase = p;
    this.winner = winner;
    this.ends = this.sim.tick + seconds(s);
    this.outbox.push(this.phaseMsg());
  }
  private phaseMsg(): ServerMsg {
    return {
      t: 'phase',
      phase: this.phase,
      round: this.round,
      score: [...this.score],
      endsTick: this.ends,
      winner: this.winner,
    };
  }
  private toLobby() {
    this.sim.live = false;
    this.sim.frozen = false;
    for (const m of this.members.values()) {
      m.player.alive = false;
      m.ready = !!m.bot;
    }
    this.setPhase('lobby', 0);
    this.roster();
    this.flush();
  }
  private aliveOf(t: 0 | 1) {
    return this.team(t).filter(m => m.player.alive);
  }
  private endRound(w: 0 | 1 | -1) {
    this.sim.live = false;
    if (w !== -1) this.score[w]++;
    const won = w !== -1 && this.score[w] >= ROUNDS_TO_WIN;
    this.setPhase(won ? 'matchEnd' : 'roundEnd', won ? MATCH_END_SECONDS : ROUND_END_SECONDS, w);
    this.rosterDirty = true;
  }
  private flow() {
    const over = this.sim.tick >= this.ends;
    if (this.phase === 'countdown' && over) {
      this.sim.frozen = false;
      this.sim.live = true;
      this.setPhase('live', ROUND_SECONDS);
    } else if (this.phase === 'live') {
      const a = this.aliveOf(0),
        b = this.aliveOf(1);
      if (!a.length || !b.length) this.endRound(a.length ? 0 : b.length ? 1 : -1);
      else if (over) {
        const hp = (l: Member[]) => l.reduce((s, m) => s + m.player.hp, 0);
        const d = a.length - b.length || hp(a) - hp(b);
        this.endRound(d > 0 ? 0 : d < 0 ? 1 : -1);
      }
    } else if (this.phase === 'roundEnd' && over) this.nextRound();
    else if (this.phase === 'matchEnd' && over) this.toLobby();
  }
  tick() {
    if (this.phase === 'lobby') {
      this.sim.tick++;
      for (const m of this.members.values()) m.player.queue.length = 0;
      if (this.rosterDirty && this.sim.tick > this.rosterAt) this.roster();
      this.flush();
      return;
    }
    for (const m of this.members.values())
      if (m.bot && m.player.alive) this.sim.pushInputs(m.player, this.sim.tick, [m.bot.think(this.sim, m.player)]);
    this.sim.step();
    this.flow();
    if ((this.phase as Phase) === 'lobby') return;
    if (this.rosterDirty && this.sim.tick > this.rosterAt) this.roster();
    this.flush();
    this.snapshots();
  }
  private flush() {
    const o = this.outbox;
    this.outbox = [];
    for (const m of o) this.send(m);
  }
  private roster() {
    this.rosterDirty = false;
    this.rosterAt = this.sim.tick + 60;
    const players: RosterEntry[] = [...this.members.values()].map(m => ({
      id: m.id,
      name: m.name,
      team: m.team,
      ready: m.ready,
      bot: !!m.bot,
      host: m.id === this.host,
      kills: m.player.kills,
      deaths: m.player.deaths,
      dmg: m.player.dmg,
      ping: m.ping,
    }));
    this.send({ t: 'roster', players, bots: this.bots, level: this.level });
  }
  private snapshots() {
    const players: NetPlayer[] = [];
    for (const { player: p } of this.members.values()) {
      if (!p.alive) continue;
      const m = p.move,
        a = p.arms;
      players.push({
        id: p.id,
        flags:
          PF.ALIVE |
          (m.grounded ? PF.GROUND : 0) |
          (m.climbing ? PF.CLIMB : 0) |
          (m.zip >= 0 ? PF.ZIP : 0) |
          (a.ads > 0.5 ? PF.ADS : 0) |
          (a.reload > 0 ? PF.RELOAD : 0) |
          (m.slide > 0 ? PF.SLIDE : 0) |
          (p.fireFlag > 0 ? PF.FIRE : 0),
        p: m.p,
        v: m.v,
        yaw: p.yaw,
        pitch: p.pitch,
        h: m.h,
        hp: p.hp,
        slot: a.slot,
        held: p.held?.id ?? -1,
        heldKind: p.held?.kind ?? null,
      });
    }
    const props = this.sim.netProps();
    for (const m of this.members.values())
      if (m.conn)
        m.conn.sendFast(
          encodeSnapshot({
            tick: this.sim.tick,
            ack: m.player.ack,
            self: m.player.alive ? { move: m.player.move, arms: m.player.arms } : null,
            players,
            props,
          }),
        );
  }
}
