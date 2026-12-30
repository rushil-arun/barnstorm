/** Weapon rules shared by client prediction and the server. */
import { type Quat, type V3, add, clamp, norm, qAxis, qMul, qRot, rng, viewDir, yawQuat } from './math.ts';
import { DT, MAX_HP } from './constants.ts';
import { B, type Input, type MoveState, eyePos } from './movement.ts';
import { type PropKind, propDef } from './props.ts';
export type WeaponId = 'rifle' | 'shotgun' | 'pistol' | 'hatchet' | 'grenade' | 'smg';
export interface WeaponDef {
  name: string;
  dmg: number;
  head: number;
  rate: number;
  mag: number;
  reserve: number;
  reload: number;
  pellets: number;
  hip: number;
  ads: number;
  range: number;
  falloff: [number, number, number];
  auto: boolean;
  pieceDmg: number;
  push: number;
  kick: number;
  zoom: number;
}
/** rate = seconds between shots; falloff = [start m, end m, min multiplier]; spreads in radians. */
export const WEAPONS: Record<WeaponId, WeaponDef> = {
  rifle: {
    name: 'Ranch Rifle',
    dmg: 34,
    head: 2,
    rate: 0.17,
    mag: 12,
    reserve: 60,
    reload: 2.1,
    pellets: 1,
    hip: 0.028,
    ads: 0.0012,
    range: 160,
    falloff: [45, 100, 0.7],
    auto: true,
    pieceDmg: 1,
    push: 5,
    kick: 0.018,
    zoom: 2.4,
  },
  shotgun: {
    name: 'Coach Gun',
    dmg: 13,
    head: 1.4,
    rate: 0.32,
    mag: 2,
    reserve: 24,
    reload: 1.7,
    pellets: 10,
    hip: 0.048,
    ads: 0.034,
    range: 45,
    falloff: [13, 30, 0.25],
    auto: false,
    pieceDmg: 1.3,
    push: 3,
    kick: 0.05,
    zoom: 1.2,
  },
  pistol: {
    name: 'Service Pistol',
    dmg: 30,
    head: 1.8,
    rate: 0.13,
    mag: 9,
    reserve: 54,
    reload: 1.3,
    pellets: 1,
    hip: 0.016,
    ads: 0.002,
    range: 90,
    falloff: [25, 60, 0.6],
    auto: false,
    pieceDmg: 0.8,
    push: 3,
    kick: 0.014,
    zoom: 1.8,
  },
  hatchet: {
    name: 'Hatchet',
    dmg: 55,
    head: 1.4,
    rate: 0.55,
    mag: 0,
    reserve: 0,
    reload: 0,
    pellets: 1,
    hip: 0,
    ads: 0,
    range: 2.3,
    falloff: [9, 9, 1],
    auto: true,
    pieceDmg: 1.6,
    push: 7,
    kick: 0.01,
    zoom: 1,
  },
  grenade: {
    name: 'Stick Grenade',
    dmg: 0,
    head: 1,
    rate: 0.9,
    mag: 2,
    reserve: 0,
    reload: 0,
    pellets: 0,
    hip: 0,
    ads: 0,
    range: 0,
    falloff: [1, 1, 1],
    auto: false,
    pieceDmg: 0,
    push: 0,
    kick: 0,
    zoom: 1,
  },
  smg: {
    name: 'Grease Gun',
    dmg: 17,
    head: 1.5,
    rate: 0.08,
    mag: 30,
    reserve: 90,
    reload: 2,
    pellets: 1,
    hip: 0.026,
    ads: 0.009,
    range: 90,
    falloff: [14, 40, 0.5],
    auto: true,
    pieceDmg: 0.5,
    push: 2.5,
    kick: 0.0075,
    zoom: 1.4,
  },
};
export const SLOTS: WeaponId[] = ['rifle', 'shotgun', 'pistol', 'hatchet', 'grenade', 'smg'];
export interface ArmState {
  slot: number;
  ammo: number[];
  reserve: number[];
  cool: number;
  reload: number;
  swap: number;
  prev: number;
  ads: number;
  bloom: number;
}
export const newArms = (): ArmState => ({
  slot: 0,
  ammo: SLOTS.map(s => WEAPONS[s].mag),
  reserve: SLOTS.map(s => WEAPONS[s].reserve),
  cool: 0,
  reload: 0,
  swap: 0,
  prev: 0,
  ads: 0,
  bloom: 0,
});
export const cloneArms = (a: ArmState): ArmState => ({ ...a, ammo: [...a.ammo], reserve: [...a.reserve] });
export interface Shot {
  weapon: WeaponId;
  o: V3;
  dirs: V3[];
}
/** Seconds between hip and full aim. */
const ADS_TIME = 0.16;
/** Advances timers and returns a shot if the trigger fires on this input. `busy` = holding a prop / on ladder: cannot shoot. */
export function stepArms(a: ArmState, inp: Input, m: MoveState, busy: boolean): Shot | null {
  const down = inp.buttons & ~a.prev;
  a.prev = inp.buttons;
  if (inp.slot !== a.slot && inp.slot >= 0 && inp.slot < SLOTS.length) {
    a.slot = inp.slot;
    a.swap = 0.35;
    a.reload = 0;
    a.ads = 0;
  }
  const id = SLOTS[a.slot],
    w = WEAPONS[id];
  a.cool = Math.max(0, a.cool - DT);
  a.swap = Math.max(0, a.swap - DT);
  a.bloom = Math.max(0, a.bloom - DT * 2.2);
  const raise = inp.buttons & B.ADS && !busy && w.zoom > 1 && a.reload === 0;
  a.ads = clamp(a.ads + (raise ? DT : -DT) / ADS_TIME, 0, 1);
  if (a.reload > 0) {
    a.reload -= DT;
    if (a.reload <= 0) {
      a.reload = 0;
      const n = Math.min(w.mag - a.ammo[a.slot], a.reserve[a.slot]);
      a.ammo[a.slot] += n;
      a.reserve[a.slot] -= n;
    }
    return null;
  }
  if (busy) return null;
  const startReload = () => {
    if (w.reload > 0 && a.ammo[a.slot] < w.mag && a.reserve[a.slot] > 0) a.reload = w.reload;
  };
  if (down & B.RELOAD) {
    startReload();
    return null;
  }
  if (!(w.auto ? inp.buttons : down) || !((w.auto ? inp.buttons : down) & B.FIRE) || a.cool > 0 || a.swap > 0)
    return null;
  if (w.mag > 0) {
    if (a.ammo[a.slot] <= 0) {
      startReload();
      return null;
    }
    a.ammo[a.slot]--;
  }
  a.cool = w.rate;
  const o = eyePos(m),
    moving = Math.hypot(m.v[0], m.v[2]) / 7,
    base =
      (w.hip + (w.ads - w.hip) * a.ads) * (1 + (m.grounded ? 0.5 * moving : 1.4) * (1 - 0.6 * a.ads)) +
      a.bloom * 0.012 * (1 - 0.6 * a.ads);
  a.bloom = Math.min(1.5, a.bloom + 0.35);
  const R = rng(inp.seq * 7919 + 17),
    dirs: V3[] = [],
    fw = viewDir(inp.yaw, inp.pitch),
    q = qMul(yawQuat(inp.yaw), qAxis([1, 0, 0], inp.pitch));
  for (let i = 0; i < w.pellets; i++) {
    const r = base * Math.sqrt(R()),
      t = R() * Math.PI * 2;
    dirs.push(norm(add(fw, qRot(q, [Math.cos(t) * r, Math.sin(t) * r, 0]))));
  }
  return { weapon: id, o, dirs };
}
export const falloff = (w: WeaponDef, d: number) => {
  const [a, b, m] = w.falloff;
  return d <= a ? 1 : d >= b ? m : 1 + ((m - 1) * (d - a)) / (b - a);
};
/** Where a carried prop sits. Used by the server (bullets hit it) and by every client (rendering), so it is never sent. */
export function heldPose(kind: PropKind, m: { p: V3; h: number }, yaw: number, pitch: number): { p: V3; q: Quat } {
  const d = propDef(kind),
    long = kind === 'ladder' || kind === 'plank',
    qy = yawQuat(yaw),
    pt = Math.max(-0.7, Math.min(0.6, pitch * 0.6));
  if (kind === 'shovel')
    // blade ahead, handle at the hip
    return {
      p: add([m.p[0], m.p[1] + m.h * 0.64, m.p[2]], qRot(qy, [0.12, pt * 0.4, -0.72])),
      q: qMul(qy, qAxis([1, 0, 0], pt * 0.8 - 0.25)),
    };
  if (long) {
    // Carried across the body like a battering ram. A ladder lies flat, so its carrier sees both rails and the rungs.
    const flat = kind === 'ladder',
      q = qMul(qMul(qy, qAxis([1, 0, 0], pt - (flat ? 1.5 : 0))), qAxis([0, 0, 1], Math.PI / 2));
    return { p: add([m.p[0], m.p[1] + m.h * (flat ? 0.68 : 0.62), m.p[2]], qRot(qy, [0, 0, flat ? -1.05 : -0.75])), q };
  }
  const reach = 0.45 + d.h[2],
    y = m.p[1] + m.h * 0.6 + pt * 0.55;
  return { p: add([m.p[0], y, m.p[2]], qRot(qy, [0, 0, -reach])), q: qMul(qy, qAxis([1, 0, 0], pt * 0.5)) };
}
/** Whether using up this prop would do its carrier any good. */
export function useful(k: PropKind, hp: number, a: Pick<ArmState, 'ammo' | 'reserve'>): boolean {
  const u = propDef(k).use;
  if (u?.dig) return true; // where, is a question for `nextScoop`
  if (u?.heal) return hp < MAX_HP;
  return !!u?.ammo && (SLOTS.some((s, i) => a.reserve[i] < WEAPONS[s].reserve) || a.ammo[4] < WEAPONS.grenade.mag);
}
/** What an ammo tin does. */
export function restock(a: ArmState) {
  SLOTS.forEach((s, i) => (a.reserve[i] = WEAPONS[s].reserve));
  a.ammo[4] = Math.min(WEAPONS.grenade.mag, a.ammo[4] + 1);
}
export const heavyOf = (k: PropKind | null) => (k ? Math.min(1, propDef(k).mass / 34) : 0);
