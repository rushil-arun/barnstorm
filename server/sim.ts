/** Authoritative game simulation for one room: players, props, bullets, blasts, destruction. Knows nothing about sockets or lobbies. */
import {
  type Quat,
  type V3,
  add,
  addScaled,
  clamp,
  dist,
  dot,
  lerp,
  lerp3,
  lerpAngle,
  len,
  norm,
  qAxis,
  qMul,
  scale,
  sub,
  viewDir,
  yawQuat,
} from '../shared/math.ts';
import { reachProp } from '../shared/reach.ts';
import { DT, HEAD_R, MAX_HP, MAX_LOOSE_PROPS, MAX_REWIND_TICKS, PLAYER_R, TICK_RATE } from '../shared/constants.ts';
import { World, type Box, makeBox, rayBox, rayCapsule, raySphere, sphereBox } from '../shared/world.ts';
import { B, type Input, type MoveState, eyePos, newMove } from '../shared/movement.ts';
import { stepPlayer } from '../shared/player.ts';
import {
  type ArmState,
  type Shot,
  WEAPONS,
  type WeaponDef,
  falloff,
  heldPose,
  newArms,
  restock,
  useful,
} from '../shared/combat.ts';
import { MAT_PEN } from '../shared/map.ts';
import { PROPS, type PropKind, propDef } from '../shared/props.ts';
import type { Cause, PropState, ServerMsg, ShotHit, WorldSync } from '../shared/protocol.ts';
import { MAP, STRUCT, obbOverlap, unsupported } from './structure.ts';
import { type Body, Physics, arr, qarr, vec } from './physics.ts';

export interface QueuedInput {
  inp: Input;
  view: number;
}
interface Pose {
  tick: number;
  p: V3;
  h: number;
  yaw: number;
  pitch: number;
  held: PropKind | null;
  alive: boolean;
}
const HIST = 64;
export interface Player {
  id: number;
  team: 0 | 1;
  hp: number;
  alive: boolean;
  move: MoveState;
  arms: ArmState;
  yaw: number;
  pitch: number;
  held: Prop | null;
  usedAt: number; // tick at which the held thing is used up, 0 = not using it
  kickCd: number;
  body: Body;
  hist: Pose[];
  queue: QueuedInput[];
  lastSeq: number;
  ack: number;
  credit: number;
  starved: number;
  spare: number; // fewest inputs left waiting during the current second
  trim: boolean;
  fireFlag: number;
  kills: number;
  deaths: number;
  dmg: number;
}
export interface Prop {
  id: number;
  kind: PropKind;
  hp: number;
  body: Body | null;
  holder: Player | null;
  fixed: boolean;
  p: V3;
  q: Quat;
  v: V3;
  by: number;
  thrownAt: number;
  hit: Set<number>;
  fuse: number;
  awakeUntil: number;
  doom: number;
  doomBy: number;
  thudAt: number;
}
const STARVE_TICKS = 12;
/** Metres ahead and sideways to try, nearest first, when a prop cannot be set down exactly in front. */
const NUDGES = [0, 0.15, 0.3, 0.45]
  .flatMap(x => [0, -0.15, 0.15, -0.3, 0.3, -0.45, 0.45].map(s => [x, s] as const))
  .sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
const CREDIT_CAP = 15,
  CAR_SAFE = new Set(['invisible']);
const skipInvisible = (b: Box) => b.piece >= 0 && CAR_SAFE.has(MAP.pieces[b.piece].mat);
let settled: { p: V3; q: Quat }[] | null = null; // resting poses of the initial props, computed once

export class Sim {
  world = new World(MAP);
  phys = new Physics();
  players = new Map<number, Player>();
  props = new Map<number, Prop>();
  tick = 0;
  live = false;
  frozen = false;
  hp = new Float32Array(MAP.pieces.length);
  emit: (m: ServerMsg) => void;
  onDeath: (victim: Player, by: number) => void = () => {};
  private nextProp = 1;
  private broken: { id: number; at: V3; power: number }[] = [];
  private healCursor = 0;
  constructor(emit: (m: ServerMsg) => void) {
    this.emit = emit;
    this.reset();
  }
  dispose() {
    this.phys.free();
  }

  // ------------------------------------------------------------ lifecycle
  reset() {
    for (const p of [...this.props.values()]) this.dropBody(p);
    this.props.clear();
    this.world.reset();
    this.broken = [];
    for (let i = 0; i < this.hp.length; i++) {
      this.hp[i] = MAP.pieces[i].hp;
      if (!this.phys.pieces[i].isEnabled()) this.phys.pieces[i].setEnabled(true);
    }
    for (const p of this.players.values()) {
      p.held = null;
      p.usedAt = 0;
      p.alive = false;
      p.body.setTranslation({ x: p.id * 2, y: -50, z: 0 }, false);
    }
    const made = MAP.props.map((s, i) => {
      const r = settled?.[i];
      const pr = this.spawnProp(s.kind, r?.p ?? s.p, r?.q ?? yawQuat(s.yaw), undefined, true);
      if (s.kind === 'ladder') {
        pr.fixed = true;
        this.phys.setFixed(pr.body!, true);
      }
      return pr;
    });
    if (!settled) {
      for (let i = 0; i < 240; i++) this.phys.step();
      settled = made.map(p => ({ p: arr(p.body!.translation()), q: qarr(p.body!.rotation()) }));
      this.refreshProps();
    }
    for (const p of made) {
      p.body!.setLinvel({ x: 0, y: 0, z: 0 }, false);
      p.body!.setAngvel({ x: 0, y: 0, z: 0 }, false);
      p.body!.sleep();
      p.awakeUntil = 0;
    }
  }
  sync(): WorldSync {
    const dead: number[] = [];
    this.world.alive.forEach((a, i) => {
      if (!a) dead.push(i);
    });
    return { dead, props: [...this.props.values()].map(p => this.propState(p)) };
  }
  propState(p: Prop): PropState {
    return {
      id: p.id,
      kind: p.kind,
      p: p.p,
      q: p.q,
      holder: p.holder?.id ?? -1,
      ...(p.fuse > 0 ? { fuse: p.fuse } : {}),
    };
  }
  addPlayer(id: number, team: 0 | 1): Player {
    const p: Player = {
      id,
      team,
      hp: 0,
      alive: false,
      move: newMove([0, 0, 0]),
      arms: newArms(),
      yaw: 0,
      pitch: 0,
      held: null,
      usedAt: 0,
      kickCd: 0,
      body: this.phys.player(),
      hist: [],
      queue: [],
      lastSeq: 0,
      ack: 0,
      credit: 5,
      starved: 0,
      spare: Infinity,
      trim: false,
      fireFlag: 0,
      kills: 0,
      deaths: 0,
      dmg: 0,
    };
    this.players.set(id, p);
    return p;
  }
  removePlayer(id: number) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.held) this.release(p, 'drop');
    this.phys.remove(p.body);
    this.players.delete(id);
  }
  spawn(p: Player, at: V3, yaw: number) {
    if (p.held) this.release(p, 'drop');
    p.move = newMove(at);
    p.arms = newArms();
    p.hp = MAX_HP;
    p.alive = true;
    p.yaw = yaw;
    p.pitch = 0;
    p.kickCd = 0;
    p.hist = [];
    this.record(p);
    this.emit({ t: 'spawn', id: p.id, p: at, yaw });
  }
  // ------------------------------------------------------------ inputs
  pushInputs(p: Player, view: number, inputs: Input[]) {
    for (const inp of inputs)
      if (inp.seq > p.lastSeq) {
        p.lastSeq = inp.seq;
        p.queue.push({ inp, view });
      }
    if (p.queue.length > 40) p.queue.splice(0, p.queue.length - 40);
  }
  /** Credits accrue at real time (plus 1% for clock drift), so however many inputs a client floods in, it never moves
   *  faster than real time beyond a 250 ms burst after lag. The queue is the jitter buffer: if inputs have been waiting
   *  for a whole second it is deeper than the connection needs, so one extra input is consumed to win that latency back. */
  private consume(p: Player) {
    p.credit = Math.min(CREDIT_CAP, p.credit + 1.01);
    if (this.tick % TICK_RATE === 0) {
      p.trim = p.spare > 0 && p.spare < Infinity;
      p.spare = Infinity;
    }
    let n = p.queue.length > 8 ? 3 : p.queue.length > 3 || (p.trim && p.queue.length > 1) ? 2 : 1;
    n = Math.min(n, p.queue.length, Math.floor(p.credit));
    if (n > 1) p.trim = false;
    p.spare = Math.min(p.spare, p.queue.length - n);
    if (n === 0) {
      if (p.queue.length > 0 || ++p.starved <= STARVE_TICKS || !p.alive) return;
      p.credit = 0; // the connection has stalled: let gravity act instead of leaving them hanging in the air
      const inp: Input = { seq: p.ack, buttons: 0, yaw: p.yaw, pitch: p.pitch, slot: p.arms.slot };
      this.stepPlayer(p, { inp, view: this.tick });
      return;
    }
    p.starved = 0;
    p.credit -= n;
    for (const q of p.queue.splice(0, n)) {
      p.ack = q.inp.seq;
      this.stepPlayer(p, q);
    }
  }
  private stepPlayer(p: Player, q: QueuedInput) {
    if (!p.alive) return;
    const { inp, fx, shot, action, kick } = stepPlayer(p, q.inp, this.world, {
        frozen: this.frozen,
        held: p.held?.kind ?? null,
      }),
      m = p.move;
    p.yaw = inp.yaw;
    p.pitch = inp.pitch;
    p.kickCd = Math.max(0, p.kickCd - DT);
    if (fx.landed > 17 && this.live) this.hurt(p, (fx.landed - 17) * 7, -1, 'fall', false, m.p);
    if (!p.alive) return;
    for (const id of fx.touched) {
      const pr = this.props.get(id);
      if (pr?.body && !pr.fixed && propDef(pr.kind).mass <= 20) {
        const k = Math.min(3, 26 / propDef(pr.kind).mass),
          wish = this.wish(inp);
        pr.body.applyImpulse(vec(scale([wish[0], 0.12, wish[2]], k * propDef(pr.kind).mass * 0.22)), true);
        pr.by = p.id;
      }
    }
    if (action === 'pickup') this.pickup(p);
    else if (action === 'use') this.startUse(p);
    else if (action) this.release(p, action);
    if (kick && p.kickCd === 0) this.kick(p);
    if (shot) this.fire(p, shot, clamp(q.view, this.tick - MAX_REWIND_TICKS, this.tick));
    if (Math.abs(m.p[0]) > 45 || Math.abs(m.p[2]) > 40 || m.p[1] < -3 || !Number.isFinite(m.p[0])) {
      m.p = [0, 0.02, 0];
      m.v = [0, 0, 0];
      if (this.live) this.hurt(p, 1000, -1, 'fall', false, m.p);
    }
  }
  private wish(i: Input): V3 {
    const f = (i.buttons & B.FWD ? 1 : 0) - (i.buttons & B.BACK ? 1 : 0),
      r = (i.buttons & B.RIGHT ? 1 : 0) - (i.buttons & B.LEFT ? 1 : 0),
      s = Math.sin(i.yaw),
      c = Math.cos(i.yaw);
    return norm([-s * f + c * r, 0, -c * f - s * r]);
  }

  // ------------------------------------------------------------ main step
  step() {
    this.tick++;
    for (const p of this.players.values()) this.consume(p);
    for (const p of this.players.values()) {
      if (p.fireFlag > 0) p.fireFlag--;
      this.record(p);
      p.body.setNextKinematicTranslation(
        p.alive
          ? { x: p.move.p[0], y: p.move.p[1] + 0.9 - (p.move.h < 1.5 ? 0.3 : 0), z: p.move.p[2] }
          : { x: p.id * 2, y: -50, z: 0 },
      );
      this.finishUse(p);
      if (p.held) {
        const h = heldPose(p.held.kind, p.move, p.yaw, p.pitch);
        p.held.p = h.p;
        p.held.q = h.q;
      }
    }
    this.fuses();
    this.phys.step();
    this.refreshProps();
    this.flushBreaks();
  }
  private record(p: Player) {
    p.hist.push({
      tick: this.tick,
      p: [...p.move.p],
      h: p.move.h,
      yaw: p.yaw,
      pitch: p.pitch,
      held: p.held?.kind ?? null,
      alive: p.alive,
    });
    if (p.hist.length > HIST) p.hist.shift();
  }
  poseAt(p: Player, tick: number): Pose | null {
    const h = p.hist;
    if (!h.length) return null;
    let i = h.length - 1;
    while (i > 0 && h[i].tick > tick) i--;
    const a = h[i],
      b = h[i + 1];
    if (!b || a.tick >= tick) return a;
    const t = (tick - a.tick) / (b.tick - a.tick);
    return {
      ...a,
      p: lerp3(a.p, b.p, t),
      h: lerp(a.h, b.h, t),
      yaw: lerpAngle(a.yaw, b.yaw, t),
      pitch: lerp(a.pitch, b.pitch, t),
    };
  }

  // ------------------------------------------------------------ props
  spawnProp(kind: PropKind, p: V3, q: Quat, v?: V3, quiet = false): Prop {
    const id = this.nextProp;
    this.nextProp = (this.nextProp % 60000) + 1;
    const pr: Prop = {
      id,
      kind,
      hp: propDef(kind).hp,
      body: this.phys.prop(kind, p, q, v),
      holder: null,
      fixed: false,
      p: [...p],
      q: [...q],
      v: v ? [...v] : [0, 0, 0],
      by: -1,
      thrownAt: -1e9,
      hit: new Set(),
      fuse: 0,
      awakeUntil: this.tick + 20,
      doom: 0,
      doomBy: -1,
      thudAt: 0,
    };
    this.props.set(id, pr);
    this.world.props.set(id, makeBox(pr.p, propDef(kind).h, q, -1, id));
    if (!quiet) this.emit({ t: 'prop+', prop: this.propState(pr), ...(v ? { v } : {}) });
    return pr;
  }
  private dropBody(p: Prop) {
    if (p.body) {
      this.phys.remove(p.body);
      p.body = null;
    }
    this.world.props.delete(p.id);
  }
  removeProp(p: Prop, broken: boolean) {
    if (!this.props.delete(p.id)) return;
    if (p.holder) {
      p.holder.held = null;
      p.holder.usedAt = 0;
      p.holder = null;
    }
    this.wakeNear(p.p, 2);
    this.dropBody(p);
    this.emit({ t: 'prop-', id: p.id, broken });
  }
  private wakeNear(at: V3, r: number) {
    for (const o of this.props.values()) if (o.body && !o.fixed && dist(o.p, at) < r + 1) o.body.wakeUp();
  }
  /** Pull poses out of Rapier, detect impacts from sudden velocity changes, and apply thrown-object damage. */
  private refreshProps() {
    for (const p of [...this.props.values()]) {
      const b = p.body;
      if (!b || (p.fixed && this.tick > p.awakeUntil) || (b.isSleeping() && this.tick > p.awakeUntil)) continue;
      const d = propDef(p.kind);
      if (!b.isSleeping()) p.awakeUntil = this.tick + 20;
      const before = p.v,
        v = arr(b.linvel());
      p.p = arr(b.translation());
      p.q = qarr(b.rotation());
      p.v = v;
      if (p.p[1] < -5 || Math.abs(p.p[0]) > 60 || Math.abs(p.p[2]) > 55) {
        this.removeProp(p, false);
        continue;
      }
      this.world.props.set(p.id, makeBox(p.p, d.h, p.q, -1, p.id));
      const sp = len(before);
      if (sp > 4.5 && d.mass >= 2 && this.live)
        for (const pl of this.players.values()) {
          if (!pl.alive || p.hit.has(pl.id) || (pl.id === p.by && this.tick - p.thrownAt < 24)) continue;
          const by = this.players.get(p.by);
          if (by && by !== pl && by.team === pl.team) continue;
          if (!this.touches(p, pl, before)) continue;
          p.hit.add(pl.id);
          const rel = len(sub(before, pl.move.v)),
            dm = Math.min(90, 0.26 * Math.pow(d.mass, 0.75) * rel * (p.kind === 'ladder' ? 1.5 : 1));
          if (dm >= 4) {
            this.hurt(pl, dm, p.by, 'prop', false, sub(p.p, scale(norm(before), 2)));
            pl.move.v = add(pl.move.v, scale(norm([before[0], 0, before[2]]), Math.min(6, dm * 0.12)));
            b.setLinvel(vec(scale(v, 0.35)), true);
            this.emit({ t: 'thud', prop: p.id, at: p.p, power: clamp(dm / 50, 0.2, 1) });
            this.hurtProp(p, dm * 0.6, p.by);
          }
          if (!this.props.has(p.id)) break;
        }
      if (!p.body) continue;
      const jolt = len(sub(before, v));
      if (jolt > 2.4 && this.tick >= p.thudAt) {
        p.thudAt = this.tick + 8;
        this.emit({ t: 'thud', prop: p.id, at: p.p, power: clamp((jolt * Math.sqrt(d.mass)) / 60, 0.05, 1) });
        if (jolt > 5 && this.live) {
          const e = jolt * Math.sqrt(d.mass) * 0.9,
            ids: number[] = [];
          const probe = addScaled(p.p, norm(before), 0.12);
          this.world.near(probe, len(d.h) + 0.1, bx => {
            if (bx.piece >= 0 && obbOverlap(makeBox(probe, d.h, p.q), bx, 0.1)) ids.push(bx.piece);
          });
          for (const id of ids.slice(0, 4)) this.hurtPiece(id, e * 1.6, p.p, 0.4);
          this.hurtProp(p, (jolt - 4) * (p.kind === 'cardboard' || p.kind === 'chair' ? 9 : 3), p.by);
        }
      }
    }
  }
  private touches(p: Prop, pl: Player, v: V3): boolean {
    const d = propDef(p.kind),
      out = [0, 0, 0, 0];
    for (const back of [0, 0.5, 1]) {
      const bx = makeBox(addScaled(p.p, v, -back * DT), [d.h[0] + 0.06, d.h[1] + 0.06, d.h[2] + 0.06], p.q);
      for (let k = 0; k < 4; k++) {
        const y = PLAYER_R + ((pl.move.h - 2 * PLAYER_R) * k) / 3;
        if (sphereBox([pl.move.p[0], pl.move.p[1] + y, pl.move.p[2]], PLAYER_R, bx, out)) return true;
      }
    }
    return false;
  }
  hurtProp(p: Prop, dmg: number, by: number) {
    if (p.doom || !this.props.has(p.id) || p.hp > 1e8) return;
    p.hp -= dmg;
    if (by >= 0) p.by = by;
    if (p.hp > 0) return;
    const d = propDef(p.kind);
    if (d.blast) {
      p.doom = 3 + ((p.id * 7) % 7);
      p.doomBy = by;
      return;
    }
    this.removeProp(p, true);
    if (d.mat === 'wood' && p.kind !== 'plank' && d.mass >= 12) this.plank(p.p, p.v);
  }
  private plank(at: V3, v: V3 = [0, 0, 0]) {
    if (this.props.size < MAX_LOOSE_PROPS)
      this.spawnProp(
        'plank',
        [at[0], Math.max(1.05, at[1]), at[2]],
        qMul(yawQuat(at[0] * 7), qAxis([0, 0, 1], 0.9)),
        add(v, [0, 1.5, 0]),
      );
  }
  private pickup(p: Player) {
    const pr = this.aimedProp(p);
    if (!pr) return;
    if (pr.fixed) {
      pr.fixed = false;
    }
    this.wakeNear(pr.p, 2);
    this.dropBody(pr);
    pr.holder = p;
    p.held = pr;
    pr.by = p.id;
    const h = heldPose(pr.kind, p.move, p.yaw, p.pitch);
    pr.p = h.p;
    pr.q = h.q;
    this.emit({ t: 'hold', prop: pr.id, id: p.id });
  }
  aimedProp(p: Player): Prop | null {
    return reachProp(this.world, eyePos(p.move), viewDir(p.yaw, p.pitch), this.props.values(), x => !x.holder);
  }
  /** Eating and restocking take a moment, and stop when the thing leaves the hands. */
  private startUse(p: Player) {
    const u = p.held && propDef(p.held.kind).use;
    if (!p.held || !u || p.usedAt || !this.live || !useful(p.held.kind, p.hp, p.arms)) return;
    p.usedAt = this.tick + seconds(u.seconds);
    this.emit({ t: 'use', id: p.id, prop: p.held.id, ticks: seconds(u.seconds) });
  }
  private finishUse(p: Player) {
    if (!p.usedAt || this.tick < p.usedAt) return;
    p.usedAt = 0;
    const pr = p.held;
    if (!pr) return;
    const u = propDef(pr.kind).use;
    if (u?.heal) p.hp = Math.min(MAX_HP, p.hp + u.heal);
    if (u?.ammo) restock(p.arms);
    this.removeProp(pr, false);
  }
  private clear(kind: PropKind, p: V3, q: Quat): boolean {
    const h = propDef(kind).h,
      bx = makeBox(p, h, q);
    if (p[1] < 0) return false;
    let ok = true;
    this.world.near(p, bx.r, b => {
      if (ok && b.piece >= 0 && obbOverlap(bx, b, -0.02)) ok = false;
    });
    return ok;
  }
  /** Where a prop comes to rest when it is lowered from `at` in this orientation, and whether it would stay there. */
  private rest(pr: Prop, at: V3, q: Quat): { y: number; steady: boolean } {
    const bx = makeBox(at, propDef(pr.kind).h, q),
      axes = [bx.ax, bx.ay, bx.az].map((a, i) => scale(a, bx.h[i])),
      tall = axes.reduce((s, a) => s + Math.abs(a[1]), 0),
      [u, w] = [...axes].sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]));
    let top = 0,
      middle = 0;
    // A neighbour that only touches the rim is no support, so stay inside the outline.
    for (const i of [-0.7, 0, 0.7])
      for (const k of [-0.7, 0, 0.7]) {
        const from: V3 = [at[0] + u[0] * i + w[0] * k, at[1], at[2] + u[2] * i + w[2] * k],
          g = this.world.raycast(from, [0, -1, 0], 6, b => skipInvisible(b) || b.prop === pr.id),
          y = g ? at[1] - g.t : 0;
        top = Math.max(top, y);
        if (i === 0 && k === 0) middle = y;
      }
    return { y: top + tall + 0.005, steady: top - middle < 0.04 };
  }
  release(p: Player, how: 'throw' | 'drop' | 'lower' | 'place') {
    const pr = p.held;
    if (!pr) return;
    const def = propDef(pr.kind),
      m = p.move,
      hp = heldPose(pr.kind, m, p.yaw, p.pitch),
      chest: V3 = [m.p[0], m.p[1] + m.h * 0.6, m.p[2]],
      fw = viewDir(p.yaw, p.pitch),
      flat = norm([fw[0], 0, fw[2]]);
    let pos = hp.p,
      q = hp.q,
      v: V3 = [m.v[0] * 0.5, 0, m.v[2] * 0.5],
      fixed = false;
    if (how === 'place' || how === 'lower') {
      const want = 0.55 + Math.max(def.h[0], def.h[2]),
        wall = this.world.raycast(chest, flat, 1.9, b => skipInvisible(b) || b.prop >= 0);
      let yaw = p.yaw,
        d = want;
      if (wall && Math.abs(wall.n[1]) < 0.5) {
        d = Math.min(want, wall.t - def.h[2] - 0.04);
        if (pr.kind === 'ladder' && how === 'place') {
          yaw = Math.atan2(wall.n[0], wall.n[2]);
          d = wall.t * Math.abs(dot(flat, wall.n)) - def.h[2] - 0.04;
        }
      }
      v = [0, 0, 0];
      if (pr.kind === 'ladder' && how === 'place') {
        const at = addScaled(chest, wall ? scale(norm([wall.n[0], 0, wall.n[2]]), -1) : flat, Math.max(0.42, d)),
          g = this.world.raycast(at, [0, -1, 0], 6, b => skipInvisible(b) || b.prop === pr.id);
        pos = [at[0], at[1] - (g?.t ?? m.h * 0.6) + def.h[1] + 0.02, at[2]];
        q = yawQuat(yaw);
        fixed = true;
      } else {
        // Put down, a ladder or plank lies the way it was carried. Everything else stands upright.
        q = how === 'lower' && Math.max(...def.h) >= 1 ? heldPose(pr.kind, m, yaw, 0).q : yawQuat(yaw);
        // Half on an edge it would tip over, so move it a little if that gives it a firm place.
        const room = d < want ? 0 : (wall?.t ?? 1.9) - def.h[2] - 0.04 - d,
          side: V3 = [-flat[2], 0, flat[0]],
          at = (x: number, s: number) => {
            const o = addScaled(addScaled(chest, flat, Math.max(0.42, d + x)), side, s);
            return { at: o, ...this.rest(pr, o, q) };
          };
        let spot = at(0, 0);
        for (const [x, s] of NUDGES) {
          if (spot.steady) break;
          if (x > 0 && x >= room) continue;
          const next = at(x, s);
          if (next.steady) spot = next;
        }
        pos = [spot.at[0], spot.y, spot.at[2]];
      }
    }
    if (!fixed) {
      // never let go inside a wall: walk it back towards the chest, then try it upright, then end-on
      const tries: [V3, Quat][] = [];
      const w = this.world.raycast(
          chest,
          norm(sub(pos, chest)),
          dist(pos, chest),
          b => skipInvisible(b) || b.prop >= 0,
        ),
        f0 = w ? Math.max(0, w.t - 0.1) / dist(pos, chest) : 1;
      for (const f of [1, 0.7, 0.4, 0.15, 0]) if (f <= f0 + 1e-6) tries.push([lerp3(chest, pos, f), q]);
      const up = yawQuat(p.yaw),
        end = qMul(up, qAxis([1, 0, 0], Math.PI / 2));
      for (const f of [0.6, 0.2, 0])
        for (const qq of [up, end])
          tries.push([
            [lerp(chest[0], pos[0], f), Math.max(m.p[1] + def.h[1] + 0.03, chest[1]), lerp(chest[2], pos[2], f)],
            qq,
          ]);
      const t = tries.find(([a, b]) => this.clear(pr.kind, a, b)) ?? [chest, up];
      pos = t[0];
      q = t[1];
    }
    if (how === 'throw') {
      v = add(add(scale(fw, def.throwSpeed), [0, 1.6, 0]), scale(m.v, 0.7));
    }
    pr.holder = null;
    p.held = null;
    p.usedAt = 0;
    pr.p = pos;
    pr.q = q;
    pr.v = v;
    pr.by = p.id;
    pr.hit.clear();
    pr.thrownAt = this.tick;
    pr.awakeUntil = this.tick + 20;
    pr.fixed = fixed;
    pr.body = this.phys.prop(pr.kind, pos, q, v);
    if (how === 'throw') pr.body.setAngvel(vec(pr.kind === 'ladder' ? [0, 2, 0] : [fw[2] * 3, 0.6, -fw[0] * 3]), true);
    if (fixed) this.phys.setFixed(pr.body, true);
    this.world.props.set(pr.id, makeBox(pos, def.h, q, -1, pr.id));
    this.emit({ t: 'unhold', prop: pr.id, id: p.id, how, p: pos, q, v });
    if (pr.kind === 'bomb' && (how === 'throw' || how === 'place') && pr.fuse === 0) this.arm(pr);
  }
  private arm(p: Prop) {
    p.fuse = PROPS.bomb.fuse!;
    if (p.kind === 'grenade') p.fuse = PROPS.grenade.fuse!;
    this.emit({ t: 'arm', prop: p.id, fuse: p.fuse });
  }
  private loosen(p: Prop) {
    if (p.fixed && p.body) {
      p.fixed = false;
      this.phys.setFixed(p.body, false);
      p.awakeUntil = this.tick + 20;
    }
  }
  private fuses() {
    for (const p of [...this.props.values()]) {
      if (!this.props.has(p.id)) continue;
      let go = false;
      if (p.fuse > 0) {
        p.fuse -= DT;
        if (p.fuse <= 0) go = true;
      }
      if (p.doom > 0 && --p.doom === 0) {
        go = true;
        p.by = p.doomBy;
      }
      if (go) {
        const d = propDef(p.kind).blast!;
        const at: V3 = [p.p[0], Math.max(0.15, p.p[1]), p.p[2]];
        this.removeProp(p, true);
        this.explode(at, d.r, d.dmg, p.by, p.kind);
      }
    }
  }

  // ------------------------------------------------------------ damage
  hurt(p: Player, dmg: number, by: number, cause: Cause, head: boolean, from: V3) {
    if (!p.alive || !this.live || dmg < 0.5) return;
    const a = this.players.get(by);
    if (a && a !== p && a.team === p.team) return;
    dmg = Math.min(p.hp, Math.round(dmg));
    if (!dmg) dmg = Math.min(1, p.hp);
    p.hp -= dmg;
    if (a && a !== p) a.dmg += dmg;
    this.emit({ t: 'hurt', id: p.id, by, dmg, hp: p.hp, head, from, cause });
    if (p.hp <= 0) {
      p.alive = false;
      p.deaths++;
      if (a && a !== p) a.kills++;
      const dir = norm(sub(p.move.p, from));
      if (p.held) this.release(p, 'drop');
      this.emit({ t: 'die', id: p.id, by, head, cause, dir });
      this.onDeath(p, by);
    }
  }
  hurtPiece(id: number, dmg: number, at: V3, power: number) {
    if (!this.world.alive[id] || this.hp[id] === Infinity) return;
    this.hp[id] -= dmg;
    if (this.hp[id] <= 0) this.killPiece(id, at, power);
  }
  private killPiece(id: number, at: V3, power: number) {
    if (!this.world.alive[id]) return;
    this.world.alive[id] = 0;
    this.phys.pieces[id].setEnabled(false);
    this.broken.push({ id, at, power });
  }
  private flushBreaks() {
    if (!this.broken.length) return;
    const list = this.broken;
    this.broken = [];
    const groups = new Set<string>(),
      by = new Map<string, { ids: number[]; at: V3; power: number }>();
    for (const b of list) {
      const pc = MAP.pieces[b.id];
      groups.add(pc.group);
      this.wakeNear(pc.p, len(pc.h));
      const k = b.at.map(x => x.toFixed(1)).join() + b.power;
      const e = by.get(k);
      if (e) e.ids.push(b.id);
      else by.set(k, { ids: [b.id], at: b.at, power: b.power });
      if ((pc.mat === 'barnboard' || pc.mat === 'floor' || pc.mat === 'fence') && (b.id * 31 + this.tick) % 7 === 0)
        this.plank(pc.p);
    }
    for (const e of by.values()) this.emit({ t: 'break', ...e });
    for (const g of groups) {
      const fall = unsupported(MAP, STRUCT, this.world.alive, g);
      if (!fall.length) continue;
      const under = new Map<Player, number>();
      for (const id of fall) {
        const pc = MAP.pieces[id],
          b = this.world.boxes[id];
        this.world.alive[id] = 0;
        this.phys.pieces[id].setEnabled(false);
        this.wakeNear(pc.p, b.r);
        for (const p of this.players.values())
          if (
            p.alive &&
            pc.p[1] > p.move.p[1] + 1 &&
            Math.hypot(pc.p[0] - p.move.p[0], pc.p[2] - p.move.p[2]) < b.r + 0.4
          )
            under.set(p, Math.min(40, (under.get(p) ?? 0) + 8));
      }
      this.emit({ t: 'fall', ids: fall });
      for (const [p, d] of under) this.hurt(p, d, -1, 'prop', false, add(p.move.p, [0, 3, 0]));
    }
  }
  explode(at: V3, r: number, dmg: number, by: number, kind: PropKind) {
    this.emit({ t: 'boom', at, r, kind });
    // Players first, so cover that is about to be destroyed still shields them.
    for (const p of [...this.players.values()]) {
      if (!p.alive) continue;
      const c: V3 = [p.move.p[0], p.move.p[1] + p.move.h * 0.55, p.move.p[2]],
        d = Math.max(0, dist(c, at) - 0.4);
      if (d > r) continue;
      let open = 0;
      for (const y of [0.25, 0.6, 0.95]) {
        const to: V3 = [c[0], p.move.p[1] + p.move.h * y, c[2]],
          L = dist(to, at);
        if (L < 0.3 || !this.world.raycast(at, norm(sub(to, at)), L - 0.05, b => skipInvisible(b) || b.prop >= 0))
          open++;
      }
      let k = (1 - d / r) * (0.3 + (0.7 * open) / 3);
      if (p.held) {
        const f = dot(norm(sub(at, c)), viewDir(p.yaw, 0));
        if (f > 0.5) {
          k *= 0.6;
          this.hurtProp(p.held, dmg * k, by);
        }
      }
      const push = norm(sub(c, at));
      p.move.v = add(
        p.move.v,
        scale([push[0], Math.max(0.35, push[1]), push[2]], 13 * k * (kind === 'bomb' ? 1.5 : 1)),
      );
      p.move.grounded = false;
      this.hurt(p, dmg * k, by, 'blast', false, at);
    }
    const mult = kind === 'bomb' ? 8 : kind === 'grenade' ? 1.6 : 3,
      out = [0, 0, 0, 0],
      hits: [number, number][] = [];
    this.world.near(at, r, b => {
      if (b.piece >= 0 && sphereBox(at, r, b, out)) hits.push([b.piece, clamp(out[3] / r, 0, 1)]);
    });
    for (const [id, k] of hits) {
      const mat = MAP.pieces[id].mat;
      this.hurtPiece(id, dmg * mult * k * (mat === 'concrete' ? 0.36 : 1), at, clamp(0.35 + k * 0.65, 0, 1));
    }
    for (const o of [...this.props.values()]) {
      const L = dist(o.p, at);
      if (L > r || !o.body) continue;
      const k = 1 - L / r,
        m = propDef(o.kind).mass;
      this.loosen(o);
      o.by = by;
      o.thrownAt = this.tick - 100;
      o.hit.clear();
      const dir = norm(add(sub(o.p, at), [0, 0.6, 0])),
        dv = Math.min(16, (6 + dmg * 0.09) * k * clamp(24 / m, 0.7, 1.8));
      o.body.enableCcd(true);
      o.body.applyImpulse(vec(scale(dir, dv * m)), true);
      o.body.applyTorqueImpulse(vec([dir[2] * m * 0.25 * dv * 0.2, 0, -dir[0] * m * 0.25 * dv * 0.2]), true);
      if (o.kind !== 'grenade') this.hurtProp(o, dmg * k * 1.1, by);
    }
  }

  // ------------------------------------------------------------ weapons
  private fire(p: Player, s: Shot, view: number) {
    p.fireFlag = 4;
    const w = WEAPONS[s.weapon];
    if (s.weapon === 'grenade') {
      const fw = viewDir(p.yaw, p.pitch),
        h = this.world.raycast(s.o, fw, 0.7, skipInvisible),
        at = addScaled(s.o, fw, h ? Math.max(0, h.t - 0.2) : 0.5),
        v = add(add(scale(fw, PROPS.grenade.throwSpeed), [0, 2.2, 0]), scale(p.move.v, 0.6));
      const g = this.spawnProp('grenade', at, qMul(yawQuat(p.yaw), qAxis([1, 0, 0], -0.8)), v);
      g.by = p.id;
      g.thrownAt = this.tick;
      g.body!.setAngvel(vec([fw[2] * 9, 0, -fw[0] * 9]), true);
      this.arm(g);
      this.emit({ t: 'shot', id: p.id, w: s.weapon, o: s.o, ends: [], hits: [] });
      return;
    }
    const foes: { p: Player; pose: Pose; held: Box | null; prop: Prop | null }[] = [];
    for (const o of this.players.values()) {
      if (o === p || !o.alive) continue;
      const pose = this.poseAt(o, view);
      if (!pose?.alive) continue;
      let held: Box | null = null;
      if (pose.held && o.held?.kind === pose.held) {
        const h = heldPose(pose.held, pose, pose.yaw, pose.pitch);
        held = makeBox(h.p, propDef(pose.held).h, h.q, -1, o.held.id);
      }
      foes.push({ p: o, pose, held, prop: o.held });
    }
    const ends: V3[] = [],
      hits: ShotHit[] = [],
      hurt = new Map<Player, { d: number; head: boolean }>();
    let dirs = s.dirs;
    if (s.weapon === 'hatchet') {
      // forgiving melee: snap to an enemy in front if the exact ray misses
      let best = Infinity;
      for (const f of foes) {
        if (f.p.team === p.team) continue;
        const c: V3 = [f.pose.p[0], clamp(s.o[1], f.pose.p[1] + 0.3, f.pose.p[1] + f.pose.h - 0.25), f.pose.p[2]],
          r = sub(c, s.o),
          L = len(r);
        if (L < w.range + PLAYER_R && dot(norm(r), s.dirs[0]) > 0.8 && L < best) {
          best = L;
          dirs = [norm(r)];
        }
      }
    }
    for (const d of dirs) this.bullet(p, w, s.o, d, foes, ends, hits, hurt);
    this.emit({ t: 'shot', id: p.id, w: s.weapon, o: s.o, ends, hits });
    for (const [v, h] of hurt) this.hurt(v, h.d, p.id, s.weapon, h.head, s.o);
  }
  private bullet(
    p: Player,
    w: WeaponDef,
    o: V3,
    d: V3,
    foes: { p: Player; pose: Pose; held: Box | null; prop: Prop | null }[],
    ends: V3[],
    hits: ShotHit[],
    hurt: Map<Player, { d: number; head: boolean }>,
  ) {
    let k = 1,
      pens = 0;
    const passed = new Set<number>(),
      skip = (b: Box) => skipInvisible(b) || (b.piece >= 0 && passed.has(b.piece));
    for (let step = 0; step < 6; step++) {
      const h = this.world.raycast(o, d, w.range, skip);
      let t = h?.t ?? w.range,
        foe: (typeof foes)[0] | null = null,
        head = false,
        shield: (typeof foes)[0] | null = null,
        n: V3 = h?.n ?? scale(d, -1);
      for (const f of foes) {
        if (f.held) {
          const b = rayBox(o, d, t, f.held);
          if (b && b.t < t) {
            t = b.t;
            n = b.n;
            shield = f;
            foe = null;
          }
        }
        const y = f.pose.p[1] + f.pose.h,
          hs = raySphere(o, d, t, [f.pose.p[0], y - HEAD_R, f.pose.p[2]], HEAD_R),
          bs = rayCapsule(o, d, t, f.pose.p[0], f.pose.p[2], f.pose.p[1], y - HEAD_R * 1.6, PLAYER_R * 0.85);
        const b = Math.min(hs ?? Infinity, bs ?? Infinity);
        if (b < t) {
          t = b;
          foe = f;
          shield = null;
          head = hs !== null && hs <= (bs ?? Infinity) + 0.12;
          n = scale(d, -1);
        }
      }
      const at = addScaled(o, d, t),
        dmg = w.dmg * k * falloff(w, t);
      if (foe) {
        ends.push(at);
        hits.push({ p: at, n, on: 'player', id: foe.p.id });
        if (foe.p.team !== p.team) {
          const e = hurt.get(foe.p) ?? { d: 0, head: false };
          e.d += dmg * (head ? w.head : 1);
          e.head ||= head;
          hurt.set(foe.p, e);
        }
        return;
      }
      if (shield) {
        ends.push(at);
        hits.push({ p: at, n, on: 'prop', id: shield.prop!.id });
        this.hurtProp(shield.prop!, dmg, p.id);
        return;
      }
      if (!h) {
        ends.push(at);
        return;
      }
      if (h.prop >= 0) {
        const pr = this.props.get(h.prop)!;
        ends.push(at);
        hits.push({ p: at, n, on: 'prop', id: h.prop });
        if (pr.body) {
          if (pr.fixed && dmg > 30) this.loosen(pr);
          if (!pr.fixed) pr.body.applyImpulseAtPoint(vec(scale(d, w.push * 2.2)), vec(at), true);
        }
        pr.by = p.id;
        this.hurtProp(pr, dmg, p.id);
        return;
      }
      if (h.piece < 0) {
        ends.push(at);
        hits.push({ p: at, n, on: 'ground', id: -1 });
        return;
      }
      hits.push({ p: at, n, on: 'piece', id: h.piece });
      const mat = MAP.pieces[h.piece].mat,
        pen = MAT_PEN[mat];
      this.hurtPiece(h.piece, dmg * w.pieceDmg, at, 0.25);
      if (pen === 0 || w === WEAPONS.hatchet || (mat !== 'glass' && ++pens > 1)) {
        ends.push(at);
        return;
      }
      k *= pen;
      passed.add(h.piece);
    }
    ends.push(addScaled(o, d, w.range));
  }
  private kick(p: Player) {
    p.kickCd = 0.6;
    this.emit({ t: 'kick', id: p.id });
    const o: V3 = [p.move.p[0], p.move.p[1] + 0.7, p.move.p[2]],
      fw = viewDir(p.yaw, clamp(p.pitch, -0.5, 0.3)),
      flat = norm([fw[0], 0, fw[2]]),
      eye = eyePos(p.move);
    const blocked = (to: V3, self: number) => {
      const r = sub(to, eye),
        L = len(r),
        h = this.world.raycast(eye, norm(r), L, b => skipInvisible(b) || b.prop === self);
      return !!h && h.piece >= 0 && h.t < L - 0.25;
    };
    for (const pr of [...this.props.values()]) {
      if (!pr.body) continue;
      const bx = this.world.props.get(pr.id)!,
        out = [0, 0, 0, 0];
      let near = false;
      for (const f of [0.5, 0.9, 1.3]) if (sphereBox(addScaled(o, flat, f), 0.5, bx, out)) near = true;
      if (!near || blocked(pr.p, pr.id)) continue;
      this.loosen(pr);
      pr.by = p.id;
      pr.thrownAt = this.tick;
      pr.hit.clear();
      const m = propDef(pr.kind).mass,
        top: V3 = [pr.p[0], pr.p[1] + Math.min(0.5, bx.h[1] * 0.5), pr.p[2]],
        j = Math.min(m * 9, 170);
      pr.body.applyImpulseAtPoint(vec(scale(norm([flat[0], 0.28, flat[2]]), j)), vec(top), true);
      this.hurtProp(pr, 14, p.id);
    }
    for (const e of this.players.values()) {
      if (e === p || !e.alive || e.team === p.team) continue;
      const r = sub(e.move.p, p.move.p),
        L = Math.hypot(r[0], r[2]);
      if (
        L > 1.9 ||
        Math.abs(r[1]) > 1.3 ||
        (r[0] * flat[0] + r[2] * flat[2]) / (L || 1) < 0.65 ||
        blocked([e.move.p[0], e.move.p[1] + 1, e.move.p[2]], -1)
      )
        continue;
      e.move.v = add(e.move.v, [flat[0] * 9, 3.2, flat[2] * 9]);
      e.move.grounded = false;
      this.hurt(e, 18, p.id, 'kick', false, p.move.p);
    }
    const h = this.world.raycast(o, fw, 1.6, b => skipInvisible(b) || b.prop >= 0);
    if (h && h.piece >= 0) {
      const mat = MAP.pieces[h.piece].mat,
        at = addScaled(o, fw, h.t);
      this.hurtPiece(
        h.piece,
        mat === 'fence' || mat === 'glass'
          ? 200
          : mat === 'barnboard' || mat === 'plaster' || mat === 'iron' || mat === 'siding'
            ? 45
            : 5,
        at,
        0.5,
      );
    }
  }
  /** Moving props first (halved to 30 Hz when many are awake), plus two resting ones per tick so any lost packet heals itself. */
  netProps(): { id: number; p: V3; q: Quat }[] {
    const moving: Prop[] = [],
      rest: Prop[] = [];
    for (const p of this.props.values()) if (!p.holder) (p.awakeUntil >= this.tick ? moving : rest).push(p);
    let out = moving;
    if (moving.length > 24) out = moving.filter(p => (p.id + this.tick) % Math.ceil(moving.length / 40 + 1) === 0);
    for (let i = 0; i < 2 && rest.length; i++) out.push(rest[this.healCursor++ % rest.length]);
    return out;
  }
}
export const seconds = (s: number) => Math.round(s * TICK_RATE);
