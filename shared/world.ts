/** Collision world used identically by the server and by client prediction. Everything is an oriented box. */
import { type Quat, type V3, clamp, qRot } from './math.ts';
import type { GameMap, Climb, Zip, Piece } from './map.ts';
import { type Hole, floorAt, rayHoles } from './dig.ts';
export interface Box {
  p: V3;
  h: V3;
  ax: V3;
  ay: V3;
  az: V3;
  r: number;
  piece: number;
  prop: number;
} // piece/prop = id or -1
export const makeBox = (p: V3, h: V3, q: Quat, piece = -1, prop = -1): Box => ({
  p,
  h,
  ax: qRot(q, [1, 0, 0]),
  ay: qRot(q, [0, 1, 0]),
  az: qRot(q, [0, 0, 1]),
  r: Math.hypot(h[0], h[1], h[2]),
  piece,
  prop,
});
export interface Hit {
  t: number;
  n: V3;
  piece: number;
  prop: number;
} // both -1 = ground
const CELL = 2,
  OFF = 64,
  W = 128;
export class World {
  map: GameMap;
  boxes: Box[];
  alive: Uint8Array;
  /** Loose props, refreshed by the owner every tick (server: physics poses; client: snapshot poses). Held props are excluded. */
  props = new Map<number, Box>();
  holes: Hole[] = [];
  zips: Zip[];
  climbs: Climb[];
  private grid = new Map<number, number[]>();
  private stamp: Uint32Array;
  private gen = 0;
  constructor(map: GameMap) {
    this.map = map;
    this.zips = map.zips;
    this.climbs = map.climbs;
    this.boxes = map.pieces.map(p => makeBox(p.p, p.h, p.q, p.id));
    this.alive = new Uint8Array(map.pieces.length).fill(1);
    this.stamp = new Uint32Array(map.pieces.length);
    for (const b of this.boxes) {
      const e = extent(b);
      for (let i = cell(b.p[0] - e[0]); i <= cell(b.p[0] + e[0]); i++)
        for (let k = cell(b.p[2] - e[2]); k <= cell(b.p[2] + e[2]); k++) {
          const key = i * W + k;
          let c = this.grid.get(key);
          if (!c) this.grid.set(key, (c = []));
          c.push(b.piece);
        }
    }
  }
  reset() {
    this.alive.fill(1);
    this.props.clear();
    this.holes = [];
  }
  /** Height of the ground. Only digging makes it differ from 0. */
  floor(x: number, z: number): number {
    return this.holes.length ? floorAt(this.holes, x, z) : 0;
  }
  piece(id: number): Piece {
    return this.map.pieces[id];
  }
  /** Visit every live box whose bounds may touch the sphere (c, r). */
  near(c: V3, r: number, fn: (b: Box) => void) {
    this.gen++;
    for (let i = cell(c[0] - r); i <= cell(c[0] + r); i++)
      for (let k = cell(c[2] - r); k <= cell(c[2] + r); k++) {
        const l = this.grid.get(i * W + k);
        if (!l) continue;
        for (const id of l) {
          if (!this.alive[id] || this.stamp[id] === this.gen) continue;
          this.stamp[id] = this.gen;
          const b = this.boxes[id],
            d = r + b.r;
          if (sq(b.p, c) <= d * d) fn(b);
        }
      }
    for (const b of this.props.values()) {
      const d = r + b.r;
      if (sq(b.p, c) <= d * d) fn(b);
    }
  }
  /** Nearest solid hit. `d` must be unit length. `skip` returns true to ignore a box. */
  raycast(o: V3, d: V3, max: number, skip?: (b: Box) => boolean): Hit | null {
    let best = max,
      res: Hit | null = null;
    if (d[1] < -1e-6) {
      const t = -o[1] / d[1];
      if (t >= 0 && t < best && (!this.holes.length || this.floor(o[0] + d[0] * t, o[2] + d[2] * t) === 0)) {
        best = t;
        res = { t, n: [0, 1, 0], piece: -1, prop: -1 };
      }
    }
    const dug = this.holes.length ? rayHoles(this.holes, o, d, best) : null;
    if (dug && dug.t < best) {
      best = dug.t;
      res = { ...dug, piece: -1, prop: -1 };
    }
    const test = (b: Box) => {
      if (skip?.(b)) return;
      const h = rayBox(o, d, best, b);
      if (h && h.t < best) {
        best = h.t;
        res = { ...h, piece: b.piece, prop: b.prop };
      }
    };
    // 2D DDA over the grid
    this.gen++;
    let i = cell(o[0]),
      k = cell(o[2]);
    const si = d[0] > 0 ? 1 : -1,
      sk = d[2] > 0 ? 1 : -1,
      dx = Math.abs(CELL / (d[0] || 1e-12)),
      dz = Math.abs(CELL / (d[2] || 1e-12));
    let tx = ((si > 0 ? i + 1 - OFF : i - OFF) * CELL - o[0]) / (d[0] || 1e-12),
      tz = ((sk > 0 ? k + 1 - OFF : k - OFF) * CELL - o[2]) / (d[2] || 1e-12),
      t = 0;
    if (d[0] === 0) tx = Infinity;
    if (d[2] === 0) tz = Infinity;
    for (let n = 0; n < 200 && t <= best; n++) {
      const l = this.grid.get(i * W + k);
      if (l)
        for (const id of l) {
          if (!this.alive[id] || this.stamp[id] === this.gen) continue;
          this.stamp[id] = this.gen;
          test(this.boxes[id]);
        }
      if (tx < tz) {
        t = tx;
        tx += dx;
        i += si;
      } else {
        t = tz;
        tz += dz;
        k += sk;
      }
      if (i < 0 || k < 0 || i >= W || k >= W) break;
    }
    for (const b of this.props.values()) test(b);
    return res;
  }
}
const cell = (x: number) => clamp(Math.floor(x / CELL) + OFF, 0, W - 1);
const sq = (a: V3, b: V3) => {
  const x = a[0] - b[0],
    y = a[1] - b[1],
    z = a[2] - b[2];
  return x * x + y * y + z * z;
};
export const extent = (b: Box): V3 =>
  [0, 1, 2].map(i => Math.abs(b.ax[i]) * b.h[0] + Math.abs(b.ay[i]) * b.h[1] + Math.abs(b.az[i]) * b.h[2]) as V3;
export function rayBox(o: V3, d: V3, max: number, b: Box): { t: number; n: V3 } | null {
  const x = b.p[0] - o[0],
    y = b.p[1] - o[1],
    z = b.p[2] - o[2];
  const m = x * d[0] + y * d[1] + z * d[2];
  if (m < -b.r || m > max + b.r) return null;
  if (x * x + y * y + z * z - m * m > b.r * b.r + 1e-6) return null;
  let t0 = 0,
    t1 = max,
    ax: V3 | null = null,
    sg = 1;
  for (let i = 0; i < 3; i++) {
    const a = i === 0 ? b.ax : i === 1 ? b.ay : b.az,
      h = b.h[i];
    const e = a[0] * x + a[1] * y + a[2] * z,
      f = a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
    if (Math.abs(f) < 1e-9) {
      if (Math.abs(e) > h) return null;
      continue;
    }
    let u = (e - h) / f,
      v = (e + h) / f,
      s = -1;
    if (u > v) {
      const q = u;
      u = v;
      v = q;
      s = 1;
    }
    if (u > t0) {
      t0 = u;
      ax = a;
      sg = s;
    }
    if (v < t1) t1 = v;
    if (t0 > t1) return null;
  }
  if (!ax) return null; // started inside
  return { t: t0, n: [ax[0] * sg, ax[1] * sg, ax[2] * sg] };
}
export function raySphere(o: V3, d: V3, max: number, c: V3, r: number): number | null {
  const x = c[0] - o[0],
    y = c[1] - o[1],
    z = c[2] - o[2],
    m = x * d[0] + y * d[1] + z * d[2],
    q = x * x + y * y + z * z - m * m;
  if (q > r * r) return null;
  const t = m - Math.sqrt(r * r - q);
  return t >= 0 && t <= max ? t : null;
}
/** Vertical capsule from y0 to y1 (full extent) */
export function rayCapsule(
  o: V3,
  d: V3,
  max: number,
  x: number,
  z: number,
  y0: number,
  y1: number,
  r: number,
): number | null {
  let best: number | null = null;
  const take = (t: number | null) => {
    if (t !== null && (best === null || t < best)) best = t;
  };
  take(raySphere(o, d, max, [x, y0 + r, z], r));
  take(raySphere(o, d, max, [x, y1 - r, z], r));
  const ox = o[0] - x,
    oz = o[2] - z,
    a = d[0] * d[0] + d[2] * d[2],
    b = ox * d[0] + oz * d[2],
    c = ox * ox + oz * oz - r * r,
    D = b * b - a * c;
  if (a > 1e-9 && D >= 0) {
    const t = (-b - Math.sqrt(D)) / a,
      y = o[1] + d[1] * t;
    if (t >= 0 && t <= max && y >= y0 + r && y <= y1 - r) take(t);
  }
  return best;
}
/** Push-out vector of sphere (c,r) from a box, or null. Writes into `out` = [nx,ny,nz,depth]. */
export function sphereBox(c: V3, r: number, b: Box, out: number[]): boolean {
  const x = c[0] - b.p[0],
    y = c[1] - b.p[1],
    z = c[2] - b.p[2];
  const lx = x * b.ax[0] + y * b.ax[1] + z * b.ax[2],
    ly = x * b.ay[0] + y * b.ay[1] + z * b.ay[2],
    lz = x * b.az[0] + y * b.az[1] + z * b.az[2];
  const cx = clamp(lx, -b.h[0], b.h[0]),
    cy = clamp(ly, -b.h[1], b.h[1]),
    cz = clamp(lz, -b.h[2], b.h[2]);
  let dx = lx - cx,
    dy = ly - cy,
    dz = lz - cz,
    depth: number;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (d2 > r * r) return false;
  if (d2 > 1e-10) {
    const l = Math.sqrt(d2);
    dx /= l;
    dy /= l;
    dz /= l;
    depth = r - l;
  } else {
    // centre inside: leave through the nearest face
    const ex = b.h[0] - Math.abs(lx),
      ey = b.h[1] - Math.abs(ly),
      ez = b.h[2] - Math.abs(lz);
    dx = dy = dz = 0;
    if (ex < ey && ex < ez) {
      dx = Math.sign(lx) || 1;
      depth = ex + r;
    } else if (ey < ez) {
      dy = Math.sign(ly) || 1;
      depth = ey + r;
    } else {
      dz = Math.sign(lz) || 1;
      depth = ez + r;
    }
  }
  out[0] = b.ax[0] * dx + b.ay[0] * dy + b.az[0] * dz;
  out[1] = b.ax[1] * dx + b.ay[1] * dy + b.az[1] * dz;
  out[2] = b.ax[2] * dx + b.ay[2] * dy + b.az[2] * dz;
  out[3] = depth;
  return true;
}
