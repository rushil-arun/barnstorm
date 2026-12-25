/** Pooled cosmetic debris. Uses the building materials themselves, so chunks always match what broke. */
import * as THREE from 'three';
import { type GameMap, type Mat, NOT_DRAWN } from '../../shared/map.ts';
import { type Quat, type V3, add, qAxis, qMul, qRot, rng } from '../../shared/math.ts';
import { World } from '../../shared/world.ts';
import { BoxBatch, grainOf, uvOffset } from './boxes.ts';

const CAP: Partial<Record<Mat, number>> = {
  barnboard: 520,
  siding: 320,
  brick: 520,
  plaster: 260,
  beam: 160,
  floor: 260,
  metalroof: 160,
  iron: 160,
  shingle: 280,
  concrete: 160,
  stone: 180,
  glass: 220,
  fence: 160,
};
const WOOD: ReadonlySet<Mat> = new Set<Mat>(['barnboard', 'siding', 'floor', 'fence', 'beam']);
const CHUNKS: Partial<Record<Mat, number>> = {
  glass: 12,
  brick: 15,
  plaster: 8,
  metalroof: 5,
  iron: 5,
  shingle: 8,
  concrete: 8,
  stone: 7,
};
interface Chunk {
  p: V3;
  q: Quat;
  h: V3;
  grain: number;
  uv: V3;
  v: V3;
  w: V3;
  life: number;
  floor: number;
  piece: number;
} // piece = id of a whole falling piece, -1 for a fragment
class Pool {
  b: BoxBatch;
  n: number;
  next = 0;
  live = 0;
  v: Float32Array;
  w: Float32Array;
  h0: Float32Array;
  life: Float32Array;
  floor: Float32Array;
  piece: Int32Array;
  support: Int32Array;
  rest: Uint8Array;
  on: Uint8Array;
  constructor(n: number, m: THREE.Material) {
    this.n = n;
    this.b = new BoxBatch(n, m, true);
    this.b.geo.instanceCount = n;
    this.b.mesh.visible = false;
    this.v = new Float32Array(n * 3);
    this.w = new Float32Array(n * 3);
    this.h0 = new Float32Array(n * 3);
    this.life = new Float32Array(n);
    this.floor = new Float32Array(n);
    this.piece = new Int32Array(n);
    this.support = new Int32Array(n).fill(-1);
    this.rest = new Uint8Array(n);
    this.on = new Uint8Array(n);
  }
  put(c: Chunk, seed: number) {
    const i = this.next;
    this.next = (i + 1) % this.n;
    if (!this.on[i]) this.live++;
    this.on[i] = 1;
    this.rest[i] = 0;
    this.support[i] = -1;
    this.life[i] = c.life;
    this.floor[i] = c.floor;
    this.piece[i] = c.piece;
    this.v.set(c.v, i * 3);
    this.w.set(c.w, i * 3);
    this.h0.set(c.h, i * 3);
    this.b.set(i, c.p, c.q, c.h, c.grain, c.uv, seed);
    this.b.mesh.visible = true;
  }
  clear() {
    this.on.fill(0);
    this.live = 0;
    for (let i = 0; i < this.n; i++) this.b.half.fill(0, i * 4, i * 4 + 3);
    this.b.touch();
    this.b.mesh.visible = false;
  }
}
export interface Debris {
  group: THREE.Group;
  tick(dt: number): void;
  shatter(id: number, at: V3, power: number, k: number): void;
  topple(id: number): void;
  clear(): void;
  /** Drops everything that was resting on pieces that no longer exist. */
  wake(dead: ReadonlySet<number>): void;
  /** Number of resting chunks with nothing beneath them; always 0 unless something is broken. */
  hanging(): number;
}
export function createDebris(map: GameMap, world: World, looks: Record<Mat, THREE.Material>): Debris {
  const group = new THREE.Group(),
    pools = new Map<Mat, Pool>(),
    R = rng(3),
    J = () => R() * 2 - 1;
  for (const { mat } of map.pieces) {
    const n = CAP[mat];
    if (n === undefined || pools.has(mat) || NOT_DRAWN.has(mat)) continue;
    const p = new Pool(n, looks[mat]);
    if (mat === 'glass') p.b.mesh.castShadow = false;
    pools.set(mat, p);
    group.add(p.b.mesh);
  }
  /** What lies below a point: height, and the piece that holds it up (-1 = the ground). */
  const below = (p: V3): { y: number; piece: number } => {
    const h = world.raycast(p, [0, -1, 0], 40);
    return h && h.n[1] > 0.7 ? { y: p[1] - h.t, piece: h.piece } : { y: 0, piece: -1 };
  };
  const floorAt = (p: V3) => below(p).y;
  /** Size and grain of one fragment of a piece. */
  const fragment = (mat: Mat, h: V3, g: number): { h: V3; grain: number } => {
    const thin = h.indexOf(Math.min(...h));
    if (WOOD.has(mat)) {
      const s: V3 = [0.02 + R() * 0.03, 0.02 + R() * 0.03, 0.02 + R() * 0.03];
      s[g] = Math.min(Math.max(...h), 0.1 + R() * R() * 0.55);
      s[thin] = Math.min(h[thin], 0.012 + R() * 0.012);
      return { h: s, grain: g + 10 };
    }
    if (mat === 'brick') return { h: [0.04 + R() * 0.065, 0.032, 0.05], grain: g };
    const e =
        mat === 'glass'
          ? 0.05
          : mat === 'metalroof' || mat === 'iron'
            ? 0.24
            : mat === 'stone'
              ? 0.16
              : mat === 'concrete'
                ? 0.15
                : 0.1,
      s: V3 = [e * (0.35 + R()), e * (0.35 + R()), e * (0.35 + R())];
    s[thin] = mat === 'glass' ? 0.003 : mat === 'metalroof' || mat === 'iron' ? 0.007 : Math.min(s[thin], h[thin]);
    return { h: s, grain: mat === 'glass' ? 11 : g };
  };
  const shatter = (id: number, at: V3, power: number, k: number) => {
    const { mat, h, q, p } = map.pieces[id],
      pool = pools.get(mat);
    if (!pool) return;
    const fl = floorAt(p),
      n = Math.max(1, Math.round((CHUNKS[mat] ?? 7) * k)),
      g = mat === 'siding' ? (h[0] > h[2] ? 0 : 2) : grainOf(mat, h, q);
    for (let i = 0; i < n; i++) {
      const l: V3 = [J() * h[0] * 0.85, J() * h[1] * 0.85, J() * h[2] * 0.85],
        c = add(p, qRot(q, l)),
        d: V3 = [c[0] - at[0], c[1] - at[1] + 0.3, c[2] - at[2]],
        L = Math.hypot(...d) || 1,
        s = ((1.2 + power * 7) * (0.35 + R())) / (1 + L * 0.25) / L,
        f = fragment(mat, h, g);
      pool.put(
        {
          p: c,
          q,
          h: f.h,
          grain: f.grain,
          uv: add(uvOffset(p, q), l),
          v: [d[0] * s + J() * 0.8, d[1] * s * 0.7 + R() * 2.2, d[2] * s + J() * 0.8],
          w: [J() * 11, J() * 11, J() * 11],
          life: 9 + R() * 8,
          floor: fl,
          piece: -1,
        },
        R(),
      );
    }
  };
  const up = new THREE.Vector3(0, 1, 0),
    tn = new THREE.Vector3(),
    tq = new THREE.Quaternion(),
    qa: Quat = [0, 0, 0, 1];
  const spin = (P: Pool, i: number, dt: number) => {
    const q = P.b.quat,
      a = i * 3,
      b = i * 4,
      wx = P.w[a] * dt * 0.5,
      wy = P.w[a + 1] * dt * 0.5,
      wz = P.w[a + 2] * dt * 0.5,
      x = q[b],
      y = q[b + 1],
      z = q[b + 2],
      w = q[b + 3];
    const X = x + wx * w + wy * z - wz * y,
      Y = y + wy * w + wz * x - wx * z,
      Z = z + wz * w + wx * y - wy * x,
      W = w - wx * x - wy * y - wz * z,
      l = 1 / Math.sqrt(X * X + Y * Y + Z * Z + W * W);
    q[b] = X * l;
    q[b + 1] = Y * l;
    q[b + 2] = Z * l;
    q[b + 3] = W * l;
  };
  /** Half height of the rotated box. */
  const reach = (P: Pool, b: number) => {
    const q = P.b.quat,
      h = P.b.half;
    return (
      Math.abs(2 * (q[b] * q[b + 1] + q[b + 3] * q[b + 2])) * h[b] +
      Math.abs(1 - 2 * (q[b] ** 2 + q[b + 2] ** 2)) * h[b + 1] +
      Math.abs(2 * (q[b + 1] * q[b + 2] - q[b + 3] * q[b])) * h[b + 2]
    );
  };
  const settle = (P: Pool, i: number) => {
    // lie flat on the thinnest axis
    const { half, quat, pos } = P.b,
      b = i * 4,
      t = half[b] <= half[b + 1] && half[b] <= half[b + 2] ? 0 : half[b + 1] <= half[b + 2] ? 1 : 2;
    for (let j = 0; j < 4; j++) qa[j] = quat[b + j];
    const u = qRot(qa, [+(t === 0), +(t === 1), +(t === 2)]),
      s = u[1] < 0 ? -1 : 1;
    tq.setFromUnitVectors(tn.set(u[0] * s, u[1] * s, u[2] * s), up);
    quat.set(qMul(qAxis([1, 0, 0], J() * 0.06), qMul([tq.x, tq.y, tq.z, tq.w], qa)), b);
    pos[i * 3 + 1] = P.floor[i] + half[b + t] + 0.004;
    P.rest[i] = 1;
  };
  const step = (P: Pool, i: number, dt: number) => {
    const { pos, half } = P.b,
      a = i * 3,
      b = i * 4;
    if ((P.life[i] -= dt) <= 0) {
      P.on[i] = 0;
      P.live--;
      half.fill(0, b, b + 3);
      return;
    }
    if (P.life[i] < 1.2) for (let j = 0; j < 3; j++) half[b + j] = (P.h0[a + j] * P.life[i]) / 1.2;
    if (P.rest[i]) return;
    P.v[a + 1] -= 13 * dt;
    for (let j = 0; j < 3; j++) pos[a + j] += P.v[a + j] * dt;
    spin(P, i, dt);
    const lo = P.floor[i] + reach(P, b) * 0.9,
      hit = -P.v[a + 1];
    if (pos[a + 1] >= lo) return;
    // The floor was looked up elsewhere or earlier: it must still be under this chunk before anything lands on it.
    const at = below([pos[a], P.floor[i] + 0.3, pos[a + 2]]);
    P.support[i] = at.piece;
    const drop = P.floor[i] - at.y;
    P.floor[i] = at.y;
    if (drop > 0.03) return;
    pos[a + 1] = lo - drop;
    if (P.piece[i] >= 0 && hit > 2.5) {
      P.life[i] = 0;
      shatter(P.piece[i], [pos[a], lo - 1, pos[a + 2]], 0.25, 0.8);
      return;
    }
    if (hit < 1.1) {
      settle(P, i);
      return;
    }
    P.v[a + 1] = hit * 0.28;
    P.v[a] *= 0.55;
    P.v[a + 2] *= 0.55;
    for (let j = 0; j < 3; j++) P.w[a + j] *= 0.5;
  };
  return {
    group,
    shatter,
    tick(dt) {
      for (const P of pools.values()) {
        if (!P.live) {
          P.b.mesh.visible = false;
          continue;
        }
        for (let i = 0; i < P.n; i++) if (P.on[i]) step(P, i, Math.min(dt, 0.04));
        P.b.touch();
      }
    },
    wake(dead) {
      for (const P of pools.values())
        for (let i = 0; i < P.n; i++) {
          if (!P.on[i] || P.support[i] < 0 || !dead.has(P.support[i])) continue;
          const a = i * 3;
          P.floor[i] = below([P.b.pos[a], P.b.pos[a + 1], P.b.pos[a + 2]]).y;
          P.support[i] = -1;
          P.rest[i] = 0;
          P.v.fill(0, a, a + 3);
        }
    },
    hanging() {
      let n = 0;
      for (const P of pools.values())
        for (let i = 0; i < P.n; i++) {
          if (!P.on[i] || !P.rest[i]) continue;
          const [x, y, z] = P.b.pos.subarray(i * 3, i * 3 + 3);
          if (y - below([x, y, z]).y > Math.max(...P.h0.subarray(i * 3, i * 3 + 3)) + 0.05) n++;
        }
      return n;
    },
    topple(id) {
      const { mat, p, q, h } = map.pieces[id];
      if (mat === 'glass') {
        shatter(id, p, 0.2, 1);
        return;
      }
      pools.get(mat)?.put(
        {
          p,
          q,
          h,
          grain: grainOf(mat, h, q),
          uv: uvOffset(p, q),
          v: [J() * 0.7, -R(), J() * 0.7],
          w: [J() * 1.6, J() * 0.6, J() * 1.6],
          life: 8,
          floor: floorAt([p[0], p[1] - h[1] - 0.02, p[2]]),
          piece: id,
        },
        R(),
      );
    },
    clear() {
      for (const P of pools.values()) P.clear();
    },
  };
}
