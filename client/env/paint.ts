/** Paints the ground mask: paths, worn doorways, puddles, grass density. Runs in mask.worker.ts. */
import { BARN, HAYBARN, HOUSE, NOT_DRAWN, SHED, SILO, type GameMap } from '../../shared/map.ts';
import { clamp } from '../../shared/math.ts';
import { noise, ss } from './noise.ts';

/** Math.hypot is many times slower, and this runs tens of millions of times. */
const len = (x: number, z: number) => Math.sqrt(x * x + z * z);
type P2 = [number, number];
const PATHS: { pts: P2[]; w: number; rut?: boolean }[] = [
  {
    pts: [
      [-32, 20],
      [-24, 15],
      [-17, 13.5],
      [-15, 10],
    ],
    w: 1.3,
  },
  {
    pts: [
      [-15, 10],
      [-15, -10],
    ],
    w: 3.2,
  },
  {
    pts: [
      [-15, -10],
      [-10, -14.5],
      [-1, -15.2],
      [6, -14.6],
      [14, -15.4],
      [19.6, -13.9],
    ],
    w: 1.1,
  },
  {
    pts: [
      [-8.4, 0],
      [-2, 1.2],
      [4, 1.6],
      [10, 0],
      [14.6, -4],
    ],
    w: 1.2,
  },
  {
    pts: [
      [4, 1.6],
      [5, 8],
      [9, 13],
      [13, 15],
    ],
    w: 1.5,
    rut: true,
  },
  {
    pts: [
      [60, 9],
      [47, 7.4],
      [38, 6.4],
      [25, 5],
      [14, 4],
      [4, 1.6],
    ],
    w: 1.7,
    rut: true,
  },
  {
    pts: [
      [32, -22],
      [25, -17],
      [19.6, -13.9],
    ],
    w: 1.0,
  },
  {
    pts: [
      [13, 15],
      [20, 15],
    ],
    w: 3,
  },
  {
    pts: [
      [-1, 1.4],
      [-1, -15],
    ],
    w: 0.8,
  },
  {
    pts: [
      [-15, 10],
      [-9, 13],
      [-2, 10],
      [4, 5],
    ],
    w: 1.0,
  },
  {
    pts: [
      [47, 7.4],
      [47.6, 1],
      [48, -3],
    ],
    w: 1,
  },
  {
    pts: [
      [23, -12],
      [31, -11.4],
      [38, -10.2],
      [44, -9],
    ],
    w: 0.9,
  },
];
const seg = (x: number, z: number, a: P2, b: P2) => {
  const dx = b[0] - a[0],
    dz = b[1] - a[1],
    t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz), 0, 1);
  return len(x - a[0] - dx * t, z - a[1] - dz * t);
};
export const MASK = { x: 64, z: 56, nx: 1024, nz: 896 }; // half extents in metres, texels
/** r = bare dirt, g = mud and leaves, b = grass density, a = wet. */
export function paintMask(map: GameMap): Uint8Array<ArrayBuffer> {
  const { nx, nz } = MASK,
    d = new Uint8Array(nx * nz * 4),
    near = new Float32Array(nx * nz).fill(9);
  const feet = map.pieces.filter(
    p => p.p[1] - p.h[1] < 0.5 && !NOT_DRAWN.has(p.mat) && Math.abs(p.q[0]) + Math.abs(p.q[2]) < 0.01,
  );
  const px = (x: number) => ((x / MASK.x) * 0.5 + 0.5) * nx,
    pz = (z: number) => ((z / MASK.z) * 0.5 + 0.5) * nz;
  for (const p of feet) {
    const ex = Math.max(p.h[0], p.q[1] ? p.h[2] : 0),
      ez = Math.max(p.h[2], p.q[1] ? p.h[0] : 0);
    for (let j = Math.max(0, pz(p.p[2] - ez - 1.6) | 0); j < Math.min(nz, pz(p.p[2] + ez + 1.6)); j++)
      for (let i = Math.max(0, px(p.p[0] - ex - 1.6) | 0); i < Math.min(nx, px(p.p[0] + ex + 1.6)); i++) {
        const x = ((i / nx) * 2 - 1) * MASK.x,
          z = ((j / nz) * 2 - 1) * MASK.z;
        near[j * nx + i] = Math.min(
          near[j * nx + i],
          len(Math.max(0, Math.abs(x - p.p[0]) - ex), Math.max(0, Math.abs(z - p.p[2]) - ez)),
        );
      }
  }
  const inside = (x: number, z: number, b: { x: number; z: number; w: number; l: number }, m = 0) =>
    Math.abs(x - b.x) < b.w / 2 + m && Math.abs(z - b.z) < b.l / 2 + m;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const x = ((i / nx) * 2 - 1) * MASK.x,
        z = ((j / nz) * 2 - 1) * MASK.z;
      const wob = (noise(x / 9, z / 9, 1) - 0.5) * 1.9 + (noise(x / 2.4, z / 2.4, 2) - 0.5) * 0.7;
      let dirt = 0,
        rut = 0;
      for (const p of PATHS)
        for (let k = 0; k + 1 < p.pts.length; k++) {
          const a = p.pts[k],
            b = p.pts[k + 1],
            far = p.w * 1.35 + 1; // the wobble never reaches further
          if (x < Math.min(a[0], b[0]) - far || x > Math.max(a[0], b[0]) + far) continue;
          if (z < Math.min(a[1], b[1]) - far || z > Math.max(a[1], b[1]) + far) continue;
          const D = seg(x, z, a, b);
          dirt = Math.max(dirt, 1 - ss(p.w * 0.55, p.w * 1.35, D + wob * 0.75));
          if (p.rut) {
            const r = 1 - ss(0.1, 0.34, Math.abs(D - 0.78 + wob * 0.06));
            rut = Math.max(rut, r);
            dirt = Math.max(dirt, r);
            if (D < 0.45) dirt = Math.min(dirt, 0.55 + r);
          }
        }
      const bIn = inside(x, z, BARN),
        hIn = inside(x, z, HOUSE),
        sIn = inside(x, z, SHED, 0.1),
        fIn = inside(x, z, HAYBARN),
        siIn = Math.hypot(x - SILO.x, z - SILO.z) < SILO.r,
        n = near[j * nx + i];
      if (bIn || sIn || siIn || fIn) dirt = 1;
      const wall = 1 - ss(0.1, 1.3, n + wob * 0.3),
        bare = ss(0.62, 0.78, noise(x / 23 + 0.2, z / 23, 3)),
        tilled = map.stashes.reduce((m, s) => Math.max(m, 1 - ss(0.6, 1, len(x - s.x, z - s.z) + wob * 0.35)), 0),
        mud = clamp(Math.max(wall * 0.75, bare * 0.7, tilled), 0, 1);
      const wet =
        bIn || hIn || sIn || fIn
          ? 0
          : Math.max(
              rut * ss(0.52, 0.66, noise(x / 11, z / 11 + 0.5, 0)),
              ss(0.6, 0.82, noise(x / 17 + 0.6, z / 17, 1)) * dirt,
            );
      const o = (j * nx + i) * 4;
      d[o] = dirt * 255;
      d[o + 1] = mud * 255;
      d[o + 3] = wet * 200; // never fully under water, so stones and ruts break the edge
      d[o + 2] =
        (bIn || hIn || sIn || siIn || fIn || n < 0.03
          ? 0
          : clamp((1 - dirt * 1.25) * (1 - mud * 0.45) - tilled, 0, 1)) * 255;
    }
  return d;
}
