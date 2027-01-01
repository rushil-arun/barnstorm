/** Holes that players dig: a bowl in the ground with the dug-out earth heaped around it. */
import type { V3 } from './math.ts';
import { clamp } from './math.ts';
import { beyond } from './constants.ts';
import type { Stash } from './map.ts';
import type { World } from './world.ts';
export interface Hole {
  x: number;
  z: number;
  d: number; // depth in metres
}
export const MAX_DEPTH = 1; // crouching in it, you are out of sight; standing up, you can shoot over the rim
const STASH_R = 0.9; // how far off its centre a hole may be
const MAX_HOLES = 24,
  HEAP = 0.45, // no heap is higher
  FLAT = 0.35, // level bottom to stand on
  BOWL = 1.35,
  RIM = 1.55,
  RIM_W = 0.4,
  ROUGH = 0.13; // how far a spade strays from a perfect circle
/** Beyond this distance from its centre a hole changes nothing. */
export const HOLE_R = RIM + RIM_W + ROUGH;
/** Height of the ground, 0 where nobody has dug. */
export function floorAt(holes: readonly Hole[], x: number, z: number): number {
  let low = 0,
    rim = 0,
    bumps = 0;
  for (const h of holes) {
    const dx = x - h.x,
      dz = z - h.z,
      r2 = dx * dx + dz * dz;
    if (r2 >= HOLE_R * HOLE_R) continue;
    bumps ||= Math.sin(x * 4.1 + z * 1.7) + 0.7 * Math.sin(z * 5.3 - x * 2.9 + 1);
    const r = Math.sqrt(r2) + (ROUGH / 1.7) * bumps;
    if (r < BOWL) {
      const s = r < FLAT ? 0 : (r - FLAT) / (BOWL - FLAT);
      low = Math.min(low, -h.d * (1 - s * s * (3 - 2 * s)));
    }
    const k = 1 - ((r - RIM) / RIM_W) ** 2;
    if (k > 0) rim = Math.max(rim, h.d * k * k * (0.36 - 0.03 * bumps));
  }
  // Where two holes meet, the rim of one does not stand in the other: they join into a trench.
  return low + rim * clamp(1 + low / 0.2, 0, 1);
}
/** Where a ray meets dug ground, or null. Level ground is not its business. */
export function rayHoles(holes: readonly Hole[], o: V3, d: V3, max: number): { t: number; n: V3 } | null {
  let best: number | null = null;
  const flat = d[0] * d[0] + d[2] * d[2],
    under = (t: number) => {
      const x = o[0] + d[0] * t,
        z = o[2] + d[2] * t;
      return o[1] + d[1] * t <= floorAt(holes, x, z);
    };
  for (const h of holes) {
    const ox = o[0] - h.x,
      oz = o[2] - h.z,
      c = ox * ox + oz * oz - HOLE_R * HOLE_R;
    let from = 0,
      to = best ?? max;
    if (flat > 1e-9) {
      const b = ox * d[0] + oz * d[2],
        D = b * b - flat * c;
      if (D <= 0) continue;
      from = Math.max(0, (-b - Math.sqrt(D)) / flat);
      to = Math.min(to, (-b + Math.sqrt(D)) / flat);
    } else if (c > 0) continue;
    // Only the part of the ray at the height of holes and rims matters.
    if (Math.abs(d[1]) > 1e-6) {
      const a = (-MAX_DEPTH - 0.05 - o[1]) / d[1],
        b = (HEAP - o[1]) / d[1];
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    } else if (o[1] > HEAP) continue;
    if (from > to) continue;
    const n = Math.ceil((to - from) / 0.06);
    let last = from;
    for (let i = 0; i <= n; i++) {
      const t = Math.min(to, from + i * 0.06);
      if (under(t)) {
        let a = last,
          b = t;
        for (let k = 0; k < 8 && b > a; k++) {
          const m = (a + b) / 2;
          if (under(m)) b = m;
          else a = m;
        }
        best = b;
        break;
      }
      last = t;
    }
  }
  if (best === null) return null;
  const x = o[0] + d[0] * best,
    z = o[2] + d[2] * best,
    e = 0.04,
    gx = (floorAt(holes, x + e, z) - floorAt(holes, x - e, z)) / (2 * e),
    gz = (floorAt(holes, x, z + e) - floorAt(holes, x, z - e)) / (2 * e),
    l = Math.hypot(gx, 1, gz);
  return { t: best, n: [-gx / l, 1 / l, -gz / l] };
}
/** The hole after one more scoop where this player looks, or null when they cannot dig there. `i` = which hole it is. */
export function nextScoop(
  w: World,
  m: { p: V3; h: number },
  yaw: number,
  pitch: number,
): { i: number; hole: Hole } | null {
  if (m.p[1] > HEAP) return null; // on a roof or a crate
  const eye = m.h - 0.14,
    far = pitch < -0.4 ? clamp(eye / Math.tan(-pitch), 0.6, 1.5) : 1.5,
    x = m.p[0] - Math.sin(yaw) * far,
    z = m.p[2] - Math.cos(yaw) * far;
  let i = w.holes.length,
    near = 0.75;
  w.holes.forEach((h, k) => {
    const r = Math.hypot(h.x - x, h.z - z);
    if (r < near) {
      near = r;
      i = k;
    }
  });
  const old = i < w.holes.length ? w.holes[i] : null;
  if (old ? old.d >= MAX_DEPTH : i >= MAX_HOLES) return null;
  const at = old ?? { x, z, d: 0 };
  if (beyond(at.x, at.z) > -1) return null;
  let free = true;
  w.near([at.x, 0, at.z], BOWL + 0.1, b => {
    if (free && touches(b, at.x, at.z)) free = false;
  });
  const d = Math.min(MAX_DEPTH, at.d + 0.25);
  return free ? { i, hole: { x: at.x, z: at.z, d } } : null;
}
/** The stash that a hole here opens, or that somebody standing here would notice. */
export const stashAt = (stashes: readonly Stash[], x: number, z: number, r = STASH_R) =>
  stashes.find(s => Math.hypot(s.x - x, s.z - z) < r) ?? null;
/** Nobody has dug it up yet. */
export const buried = (holes: readonly Hole[], s: Stash) =>
  !holes.some(h => h.d >= MAX_DEPTH && Math.hypot(s.x - h.x, s.z - h.z) < STASH_R);
/** Whether a box stands on, in or in the way of the ground here. Roofs and beams above do not count. */
function touches(b: Parameters<Parameters<World['near']>[2]>[0], x: number, z: number): boolean {
  const e = [0, 1, 2].map(i => Math.abs(b.ax[i]) * b.h[0] + Math.abs(b.ay[i]) * b.h[1] + Math.abs(b.az[i]) * b.h[2]);
  if (b.p[1] - e[1] > 0.6) return false;
  const dx = Math.max(0, Math.abs(x - b.p[0]) - e[0]),
    dz = Math.max(0, Math.abs(z - b.p[2]) - e[2]);
  return Math.hypot(dx, dz) < BOWL;
}
