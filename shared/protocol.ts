/** Two channels:
 *  - reliable JSON over WebSocket: lobby, signalling and one-off game events
 *  - compact binary, unreliable+unordered over a WebRTC data channel (falls back to the same WebSocket): inputs and snapshots */
import type { Hole } from './dig.ts';
import type { Quat, V3 } from './math.ts';
import type { MoveState, Input } from './movement.ts';
import { type ArmState, newArms, SLOTS, type WeaponId } from './combat.ts';
import { newMove } from './movement.ts';
import { PROP_KINDS, type PropKind } from './props.ts';

export type Mode = 1 | 2 | 3; // players per team
export const BOT_LEVELS = ['easy', 'medium', 'hard'] as const;
export type BotLevel = (typeof BOT_LEVELS)[number];
export type Phase = 'lobby' | 'countdown' | 'live' | 'roundEnd' | 'matchEnd';
export interface RosterEntry {
  id: number;
  name: string;
  team: 0 | 1;
  ready: boolean;
  bot: boolean;
  host: boolean;
  kills: number;
  deaths: number;
  dmg: number;
  ping: number;
}
export interface PropState {
  id: number;
  kind: PropKind;
  p: V3;
  q: Quat;
  holder: number;
  fuse?: number;
} // holder = player id or -1; fuse = seconds left when armed
/** Sent in full on join and at the start of each round. */
export interface WorldSync {
  dead: number[];
  holes: Hole[];
  props: PropState[];
}

export type ClientMsg =
  | {
      t: 'join';
      name: string;
      mode: Mode;
      code?: string;
      how: 'create' | 'code' | 'quick' | 'practice';
      level?: BotLevel;
    }
  | { t: 'rtc'; kind: 'answer' | 'candidate'; data: string; mid?: string }
  | { t: 'team'; team: 0 | 1 }
  | { t: 'ready'; ready: boolean }
  | { t: 'bots'; on: boolean; level: BotLevel }
  | { t: 'start' } // bots/start: host only
  | { t: 'ping'; c: number; rtt: number }
  | { t: 'leave' };

export type ServerMsg =
  | { t: 'welcome'; id: number; code: string; mode: Mode; tick: number }
  | { t: 'error'; msg: string; fatal: boolean }
  | { t: 'rtc'; kind: 'offer' | 'candidate'; data: string; mid?: string }
  | { t: 'pong'; c: number; tick: number }
  | { t: 'roster'; players: RosterEntry[]; bots: boolean; level: BotLevel }
  | { t: 'phase'; phase: Phase; round: number; score: [number, number]; endsTick: number; winner: 0 | 1 | -1 } // -1 = draw / none yet
  | { t: 'sync'; world: WorldSync }
  | { t: 'spawn'; id: number; p: V3; yaw: number }
  | { t: 'shot'; id: number; w: WeaponId; o: V3; ends: V3[]; hits: ShotHit[] } // everyone except nobody: the shooter also gets it, for hit markers
  | { t: 'hurt'; id: number; by: number; dmg: number; hp: number; head: boolean; from: V3; cause: Cause }
  | { t: 'die'; id: number; by: number; head: boolean; cause: Cause; dir: V3 }
  | { t: 'break'; ids: number[]; at: V3; power: number } // pieces destroyed; power 0..1 scales debris
  | { t: 'fall'; ids: number[] } // pieces that lost support and collapse (visual)
  | { t: 'prop+'; prop: PropState; v?: V3 }
  | { t: 'prop-'; id: number; broken: boolean }
  | { t: 'hold'; prop: number; id: number }
  | { t: 'unhold'; prop: number; id: number; how: 'throw' | 'drop' | 'place'; p: V3; q: Quat; v: V3 }
  | { t: 'use'; prop: number; id: number; ticks: number } // starts eating or restocking; the prop is gone when it is done
  | { t: 'dig'; i: number; hole: Hole } // hole number i is new or deeper
  | { t: 'boom'; at: V3; r: number; kind: PropKind }
  | { t: 'arm'; prop: number; fuse: number } // bomb or grenade fuse lit
  | { t: 'thud'; prop: number; at: V3; power: number } // impact sound, 0..1
  | { t: 'kick'; id: number };
export type Cause = WeaponId | 'prop' | 'blast' | 'fall' | 'kick';
export interface ShotHit {
  p: V3;
  n: V3;
  on: 'player' | 'piece' | 'prop' | 'ground';
  id: number;
} // id: player / piece / prop id

// ---------------------------------------------------------------- binary
export class Writer {
  buf = new ArrayBuffer(8192);
  dv = new DataView(this.buf);
  o = 0;
  u8(x: number) {
    this.dv.setUint8(this.o, x);
    this.o += 1;
  }
  u16(x: number) {
    this.dv.setUint16(this.o, x, true);
    this.o += 2;
  }
  i16(x: number) {
    this.dv.setInt16(this.o, Math.max(-32768, Math.min(32767, Math.round(x))), true);
    this.o += 2;
  }
  u32(x: number) {
    this.dv.setUint32(this.o, x, true);
    this.o += 4;
  }
  f32(x: number) {
    this.dv.setFloat32(this.o, x, true);
    this.o += 4;
  }
  done() {
    return new Uint8Array(this.buf.slice(0, this.o));
  }
}
export class Reader {
  dv: DataView;
  o = 0;
  constructor(b: ArrayBuffer | Uint8Array) {
    this.dv = b instanceof Uint8Array ? new DataView(b.buffer, b.byteOffset, b.byteLength) : new DataView(b);
  }
  u8() {
    return this.dv.getUint8(this.o++);
  }
  u16() {
    const x = this.dv.getUint16(this.o, true);
    this.o += 2;
    return x;
  }
  i16() {
    const x = this.dv.getInt16(this.o, true);
    this.o += 2;
    return x;
  }
  u32() {
    const x = this.dv.getUint32(this.o, true);
    this.o += 4;
    return x;
  }
  f32() {
    const x = this.dv.getFloat32(this.o, true);
    this.o += 4;
    return x;
  }
}
const POS = 400,
  TAU = Math.PI * 2; // positions: 2.5 mm steps, +-81 m
export const packYaw = (y: number) => Math.round(((((y % TAU) + TAU) % TAU) / TAU) * 65536) & 65535;
export const unpackYaw = (u: number) => (u / 65536) * TAU;
export const packPitch = (p: number) => Math.round((p / Math.PI) * 65534);
export const unpackPitch = (i: number) => (i / 65534) * Math.PI;
/** Clients must run prediction with the quantised view angles so both sides compute the same thing. */
export const quantInput = (i: Input): Input => ({
  ...i,
  yaw: unpackYaw(packYaw(i.yaw)),
  pitch: unpackPitch(packPitch(i.pitch)),
});

export const MSG_INPUT = 1,
  MSG_SNAP = 2;
/** `inputs` = the newest few, oldest first, consecutive seq (redundancy hides packet loss). viewTick = server time the client is rendering remote entities at. */
export function encodeInputs(viewTick: number, inputs: Input[]): Uint8Array {
  const w = new Writer();
  w.u8(MSG_INPUT);
  w.f32(viewTick);
  w.u8(inputs.length);
  w.u32(inputs[0].seq);
  for (const i of inputs) {
    w.u16(i.buttons);
    w.u16(packYaw(i.yaw));
    w.i16(packPitch(i.pitch));
    w.u8(i.slot);
  }
  return w.done();
}
export function decodeInputs(b: Uint8Array): { viewTick: number; inputs: Input[] } {
  const r = new Reader(b);
  r.u8();
  const viewTick = r.f32(),
    n = Math.min(r.u8(), 32),
    s = r.u32(),
    inputs: Input[] = [];
  for (let i = 0; i < n; i++)
    inputs.push({ seq: s + i, buttons: r.u16(), yaw: unpackYaw(r.u16()), pitch: unpackPitch(r.i16()), slot: r.u8() });
  return { viewTick, inputs };
}
export const PF = { ALIVE: 1, GROUND: 2, CLIMB: 4, ZIP: 8, ADS: 16, RELOAD: 32, SLIDE: 64, FIRE: 128 } as const;
export interface NetPlayer {
  id: number;
  flags: number;
  p: V3;
  v: V3;
  yaw: number;
  pitch: number;
  h: number;
  hp: number;
  slot: number;
  held: number;
  heldKind: PropKind | null;
} // held = prop id or -1
export interface NetProp {
  id: number;
  p: V3;
  q: Quat;
}
export interface Snapshot {
  tick: number;
  ack: number;
  self: { move: MoveState; arms: ArmState } | null;
  players: NetPlayer[];
  props: NetProp[];
}
export function encodeSnapshot(s: Snapshot): Uint8Array {
  const w = new Writer(),
    pos = (p: V3, k = POS) => {
      w.i16(p[0] * k);
      w.i16(p[1] * k);
      w.i16(p[2] * k);
    };
  w.u8(MSG_SNAP);
  w.u32(s.tick);
  w.u32(s.ack);
  w.u8(s.self ? 1 : 0);
  if (s.self) {
    const m = s.self.move,
      a = s.self.arms;
    for (const x of [...m.p, ...m.v, m.h, m.coyote, m.slide, m.slideCd, m.zipT]) w.f32(x);
    w.u8((m.grounded ? 1 : 0) | (m.climbing ? 2 : 0) | (m.zipDir > 0 ? 4 : 0));
    w.u8(m.zip + 1);
    w.u16(m.prev);
    w.u8(a.slot);
    for (let i = 0; i < SLOTS.length; i++) {
      w.u8(a.ammo[i]);
      w.u8(a.reserve[i]);
    }
    for (const x of [a.cool, a.reload, a.swap, a.ads, a.bloom]) w.f32(x);
    w.u16(a.prev);
  }
  w.u8(s.players.length);
  for (const p of s.players) {
    w.u8(p.id);
    w.u8(p.flags);
    pos(p.p);
    pos(p.v, 256);
    w.u16(packYaw(p.yaw));
    w.i16(packPitch(p.pitch));
    w.u8(Math.round(p.h * 100));
    w.u8(Math.max(0, Math.min(255, Math.ceil(p.hp))));
    w.u8(p.slot);
    w.u16(p.held + 1);
    w.u8(p.heldKind ? PROP_KINDS.indexOf(p.heldKind) : 255);
  }
  w.u8(s.props.length);
  for (const p of s.props) {
    w.u16(p.id);
    pos(p.p);
    for (const x of p.q) w.i16(x * 32767);
  }
  return w.done();
}
export function decodeSnapshot(b: Uint8Array | ArrayBuffer): Snapshot {
  const r = new Reader(b),
    pos = (k = POS): V3 => [r.i16() / k, r.i16() / k, r.i16() / k];
  r.u8();
  const tick = r.u32(),
    ack = r.u32();
  let self: Snapshot['self'] = null;
  if (r.u8()) {
    const move = newMove([0, 0, 0]),
      arms = newArms(),
      f = () => r.f32();
    move.p = [f(), f(), f()];
    move.v = [f(), f(), f()];
    move.h = f();
    move.coyote = f();
    move.slide = f();
    move.slideCd = f();
    move.zipT = f();
    const fl = r.u8();
    move.grounded = !!(fl & 1);
    move.climbing = !!(fl & 2);
    move.zipDir = fl & 4 ? 1 : -1;
    move.zip = r.u8() - 1;
    move.prev = r.u16();
    arms.slot = r.u8();
    for (let i = 0; i < SLOTS.length; i++) {
      arms.ammo[i] = r.u8();
      arms.reserve[i] = r.u8();
    }
    arms.cool = f();
    arms.reload = f();
    arms.swap = f();
    arms.ads = f();
    arms.bloom = f();
    arms.prev = r.u16();
    self = { move, arms };
  }
  const players: NetPlayer[] = [],
    np = r.u8();
  for (let i = 0; i < np; i++) {
    const id = r.u8(),
      flags = r.u8(),
      p = pos(),
      v = pos(256),
      yaw = unpackYaw(r.u16()),
      pitch = unpackPitch(r.i16()),
      h = r.u8() / 100,
      hp = r.u8(),
      slot = r.u8(),
      held = r.u16() - 1,
      k = r.u8();
    players.push({ id, flags, p, v, yaw, pitch, h, hp, slot, held, heldKind: k === 255 ? null : PROP_KINDS[k] });
  }
  const props: NetProp[] = [],
    nq = r.u8();
  for (let i = 0; i < nq; i++)
    props.push({ id: r.u16(), p: pos(), q: [r.i16() / 32767, r.i16() / 32767, r.i16() / 32767, r.i16() / 32767] });
  return { tick, ack, self, players, props };
}
