/** The single map, as pure data. Everything solid is a `Piece` (an oriented box). Structures are built from many
 *  small pieces, so destruction = "piece N died", which costs a couple of bytes on the network. */
import { type Quat, type V3, QID, qAxis, qMul, qRot, add, rng } from './math.ts';
import type { PropKind } from './props.ts';
export type Mat =
  | 'barnboard'
  | 'siding'
  | 'beam'
  | 'floor'
  | 'brick'
  | 'plaster'
  | 'metalroof'
  | 'iron'
  | 'shingle'
  | 'concrete'
  | 'stone'
  | 'glass'
  | 'fence'
  | 'invisible'
  | 'car';
export const MAT_HP: Record<Mat, number> = {
  barnboard: 55,
  siding: 70,
  beam: 420,
  floor: 110,
  brick: 190,
  plaster: 75,
  metalroof: 100,
  iron: 95,
  shingle: 90,
  concrete: 520,
  stone: 260,
  glass: 1,
  fence: 40,
  invisible: Infinity,
  car: Infinity,
};
/** How much of a bullet's damage gets through a piece (0 = stops it). Applied once per shot. */
export const MAT_PEN: Record<Mat, number> = {
  barnboard: 0.6,
  siding: 0.5,
  beam: 0,
  floor: 0.4,
  brick: 0,
  plaster: 0.6,
  metalroof: 0.5,
  iron: 0.6,
  shingle: 0.4,
  concrete: 0,
  stone: 0,
  glass: 1,
  fence: 0.8,
  invisible: 1,
  car: 0,
};
/** Collision-only materials. Renderers skip these; something else draws them, or nothing should. */
export const NOT_DRAWN: ReadonlySet<Mat> = new Set<Mat>(['invisible', 'car']);
export interface Piece {
  id: number;
  mat: Mat;
  p: V3;
  h: V3;
  q: Quat;
  group: string;
  anchor: boolean;
  hp: number;
}
export interface Zip {
  id: number;
  a: V3;
  b: V3;
} // cable end points; riders hang ~2 m below
export interface Climb {
  p: V3;
  h: V3;
  n: V3;
} // climb volume; n = horizontal normal pointing away from the wall
export interface PropSpawn {
  kind: PropKind;
  p: V3;
  yaw: number;
}
export interface Spawn {
  p: V3;
  yaw: number;
}
export interface Stash {
  x: number;
  z: number;
  kinds: readonly PropKind[];
}
export interface GameMap {
  pieces: Piece[];
  zips: Zip[];
  climbs: Climb[];
  props: PropSpawn[];
  spawns: [Spawn[], Spawn[]];
  car: { p: V3; yaw: number };
  lamps: V3[];
  /** Buried things. They come up when the hole above them is as deep as it gets. */
  stashes: Stash[];
}
interface Opening {
  a: number;
  b: number;
  y0: number;
  y1: number;
  glass?: boolean;
}

export const BARN = { x: -15, z: 0, w: 13, l: 20, eave: 4.6, ridge: 8.2, loft: 3.1 };
export const HOUSE = { x: 17, z: -9, w: 11, l: 9, floor: 3, eave: 5.8, ridge: 8.4 };
export const SHED = { x: 17, z: 15, w: 9, l: 7, h: 3.1 };
/** The open hay barn in the east field. */
export const HAYBARN = { x: 48, z: -9, w: 9, l: 13, eave: 5.15, ridge: 6.95, loft: 2.9 };
export const SILO = { x: -1, z: -19, r: 2.7, h: 9.6 };

const CAR: { p: V3; yaw: number } = { p: [8.5, 0, 9.5], yaw: 0.5 };

export function buildMap(): GameMap {
  const pieces: Piece[] = [],
    climbs: Climb[] = [],
    props: PropSpawn[] = [],
    lamps: V3[] = [];
  const R = rng(7);
  const box = (group: string, mat: Mat, p: V3, h: V3, o: { q?: Quat; anchor?: boolean; hp?: number } = {}) => {
    const q = o.q ?? QID;
    pieces.push({
      id: pieces.length,
      mat,
      p,
      h,
      q,
      group,
      anchor: o.anchor ?? (q === QID && p[1] - h[1] < 0.06),
      hp: o.hp ?? MAT_HP[mat],
    });
  };
  const cuts = (a: number, b: number, step: number, extra: number[]) => {
    const n = Math.max(1, Math.round((b - a) / step)),
      s: number[] = [];
    for (let i = 0; i <= n; i++) s.push(a + ((b - a) * i) / n);
    for (const e of extra) if (e > a && e < b) s.push(e);
    s.sort((x, y) => x - y);
    return s.filter((x, i) => i === 0 || x - s[i - 1] > 0.05);
  };
  /** Axis-aligned wall built of cells, with door/window openings. axis = direction it runs along. */
  const wall = (
    g: string,
    mat: Mat,
    axis: 'x' | 'z',
    at: number,
    a: number,
    b: number,
    y0: number,
    top: number | ((u: number) => number),
    t: number,
    cw: number,
    ch: number,
    open: Opening[] = [],
  ) => {
    const us = cuts(
      a,
      b,
      cw,
      open.flatMap(o => [o.a, o.b]),
    );
    for (let i = 0; i + 1 < us.length; i++) {
      const u = (us[i] + us[i + 1]) / 2,
        hu = (us[i + 1] - us[i]) / 2;
      const y1 = typeof top === 'number' ? top : top(u);
      const here = open.filter(o => u > o.a && u < o.b);
      const ys = cuts(
        y0,
        y1,
        ch,
        here.flatMap(o => [o.y0, o.y1]),
      );
      for (let k = 0; k + 1 < ys.length; k++) {
        const y = (ys[k] + ys[k + 1]) / 2,
          hy = (ys[k + 1] - ys[k]) / 2;
        const o = here.find(o => y > o.y0 && y < o.y1);
        if (o && !o.glass) continue;
        const th = o ? 0.02 : t / 2;
        box(g, o ? 'glass' : mat, axis === 'x' ? [u, y, at] : [at, y, u], axis === 'x' ? [hu, hy, th] : [th, hy, hu]);
      }
    }
  };
  /** Gable roof with its ridge along z (axis 'z') or x. */
  const gable = (
    g: string,
    mat: Mat,
    axis: 'x' | 'z',
    cx: number,
    cz: number,
    half: number,
    length: number,
    eave: number,
    ridge: number,
    over: number,
    panel: number,
    rows: number,
  ) => {
    const rise = ridge - eave,
      ang = Math.atan2(rise, half),
      slope = Math.hypot(rise, half),
      oh = over,
      total = slope + oh,
      n = Math.round((length + 2 * oh) / panel);
    for (const s of [-1, 1])
      for (let r = 0; r < rows; r++)
        for (let i = 0; i < n; i++) {
          const along = -length / 2 - oh + ((i + 0.5) * (length + 2 * oh)) / n;
          const d = ((r + 0.5) * total) / rows; // distance down from the ridge
          const out = s * Math.cos(ang) * d,
            y = ridge - Math.sin(ang) * d + 0.06;
          const hx = total / rows / 2 + 0.01,
            hz = (length + 2 * oh) / n / 2;
          if (axis === 'z') box(g, mat, [cx + out, y, cz + along], [hx, 0.05, hz], { q: qAxis([0, 0, 1], -s * ang) });
          else box(g, mat, [cx + along, y, cz + out], [hz, 0.05, hx], { q: qAxis([1, 0, 0], s * ang) });
        }
  };
  const ramp = (g: string, mat: Mat, from: V3, to: V3, width: number, n: number) => {
    // walkable incline, along x or z
    const dx = to[0] - from[0],
      dy = to[1] - from[1],
      dz = to[2] - from[2],
      run = Math.hypot(dx, dz),
      L = Math.hypot(run, dy),
      ang = Math.atan2(dy, run);
    const q = qMul(qAxis([0, 1, 0], Math.atan2(-dz, dx)), qAxis([0, 0, 1], ang));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      box(
        g,
        mat,
        add([from[0] + dx * t, from[1] + dy * t, from[2] + dz * t], qRot(q, [0, -0.05, 0])),
        [L / n / 2, 0.05, width / 2],
        { q, anchor: i === 0 },
      );
    }
  };

  {
    // ---------- Barn: timber frame, board walls, metal roof, loft
    const { x, z, w, l, eave, ridge, loft } = BARN,
      g = 'barn',
      x0 = x - w / 2,
      x1 = x + w / 2,
      z0 = z - l / 2,
      z1 = z + l / 2;
    for (const px of [x0, x1])
      for (let i = 0; i <= 5; i++) {
        const pz = z0 + (l * i) / 5;
        box(
          g,
          'beam',
          [px + (px < x ? 0.2 : -0.2), eave / 2, pz + (i === 0 ? 0.2 : i === 5 ? -0.2 : 0)],
          [0.13, eave / 2, 0.13],
        );
      }
    for (const px of [x - 2.6, x + 2.6])
      for (let i = 1; i <= 4; i++) {
        const pz = z0 + (l * i) / 5;
        box(g, 'beam', [px, ridgeY(px) / 2, pz], [0.12, ridgeY(px) / 2, 0.12]);
      }
    function ridgeY(px: number) {
      return ridge - (Math.abs(px - x) / (w / 2)) * (ridge - eave) - 0.04;
    }
    for (let i = 0; i <= 5; i++) {
      const pz = z0 + (l * i) / 5 + (i === 0 ? 0.2 : i === 5 ? -0.2 : 0);
      box(g, 'beam', [x, eave - 0.12, pz], [w / 2 - 0.2, 0.11, 0.1]);
      if (i > 0 && i < 5) box(g, 'beam', [x, (eave + ridge) / 2, pz], [0.1, (ridge - eave) / 2, 0.1]);
    }
    box(g, 'beam', [x, ridge - 0.12, z], [0.1, 0.12, l / 2]);
    const gab = (u: number) => ridgeY(u) - 0.02;
    const big: Opening[] = [
      { a: x - 2.2, b: x + 2.2, y0: 0, y1: 3.6 },
      { a: x - 0.9, b: x + 0.9, y0: 4.9, y1: 6.7 },
    ];
    wall(g, 'barnboard', 'x', z0, x0, x1, 0, gab, 0.08, 0.5, 2.4, big);
    wall(g, 'barnboard', 'x', z1, x0, x1, 0, gab, 0.08, 0.5, 2.4, big);
    wall(g, 'barnboard', 'z', x0, z0, z1, 0, eave, 0.08, 0.5, 2.4, [
      { a: z - 5, b: z - 3.6, y0: 1.3, y1: 2.4 },
      { a: z + 3.6, b: z + 5, y0: 1.3, y1: 2.4 },
    ]);
    wall(g, 'barnboard', 'z', x1, z0, z1, 0, eave, 0.08, 0.5, 2.4, [
      { a: z - 0.8, b: z + 0.8, y0: 0, y1: 2.4 },
      { a: z - 6.6, b: z - 5.2, y0: 1.3, y1: 2.4 },
      { a: z + 5.2, b: z + 6.6, y0: 1.3, y1: 2.4 },
    ]);
    gable(g, 'metalroof', 'z', x, z, w / 2, l, eave, ridge, 0.5, 1.4, 3);
    // Loft over the north half, reached by a ladder and by a hay ramp.
    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 5; k++) {
        if (i === 5 && k === 4) continue;
        box(
          g,
          'floor',
          [x0 + 0.3 + ((i + 0.5) * (w - 0.6)) / 6, loft, z0 + 0.3 + (k + 0.5) * 1.55],
          [(w - 0.6) / 12, 0.06, 0.775],
        );
      }
    ramp(g, 'floor', [x0 + 1.2, 0, z + 5.4], [x0 + 1.2, loft + 0.06, z - 1.9], 1.4, 5);
    climbs.push({ p: [x1 - 1.4, loft / 2 + 0.3, z - 2.6], h: [0.5, loft / 2 + 0.45, 0.45], n: [0, 0, 1] });
    lamps.push([x, 4.2, z + 4], [x, 2.7, z - 5]);
    for (const [dx, dy, dz, yaw] of [
      [-4.6, 0.3, 7.6, 0],
      [-4.6, 0.85, 7.6, 0.1],
      [-3.2, 0.3, 7.8, 1.5],
      [4.8, 0.3, -7.6, 0],
      [4.7, 0.85, -7.7, 0.2],
      [4.8, 0.3, -6.8, 0],
      [3.4, 0.3, -7.5, 1.4],
      [0.6, 0.3, 1.5, 0.4],
      [-0.7, 0.3, 1.9, 0.1],
      [0, 0.85, 1.7, 0.3],
      [-4, 3.5, -7, 0.2],
      [-2.6, 3.5, -7.2, 1.2],
      [3, 3.5, -5.5, 0.1],
    ] as const)
      props.push({ kind: 'hay', p: [x + dx, dy, z + dz], yaw });
    props.push(
      { kind: 'ladder', p: [x + 5.9, 1.72, z + 3], yaw: Math.PI / 2 },
      { kind: 'barrel', p: [x + 4.5, 0.5, z + 7.8], yaw: 0 },
      { kind: 'barrel_red', p: [x + 5.2, 0.5, z + 7.2], yaw: 1 },
      { kind: 'wine_barrel', p: [x - 5.2, 0.5, z - 6.8], yaw: 0 },
      { kind: 'wine_barrel', p: [x - 5.3, 0.5, z - 5.9], yaw: 2 },
      { kind: 'bucket', p: [x - 4, 0.2, z - 5], yaw: 0 },
      { kind: 'crate', p: [x + 3.2, 0.42, z + 3.6], yaw: 0.3 },
      { kind: 'stepladder', p: [x - 2.8, 0.7, z - 3], yaw: 0.7 },
    );
  }
  {
    // ---------- Farmhouse: brick below, siding above, two floors
    const { x, z, w, l, floor, eave, ridge } = HOUSE,
      g = 'house',
      x0 = x - w / 2,
      x1 = x + w / 2,
      z0 = z - l / 2,
      z1 = z + l / 2;
    const win = (c: number, y: number): Opening => ({ a: c - 0.55, b: c + 0.55, y0: y, y1: y + 1.25, glass: true });
    const door = (c: number, half = 0.65): Opening => ({ a: c - half, b: c + half, y0: 0, y1: 2.25 });
    for (const px of [x0 + 0.16, x1 - 0.16])
      for (const pz of [z0 + 0.16, z1 - 0.16]) box(g, 'beam', [px, eave / 2, pz], [0.14, eave / 2, 0.14]);
    for (const pz of [z0 + 0.16, z1 - 0.16]) box(g, 'beam', [x, eave / 2, pz], [0.1, eave / 2, 0.1]);
    wall(g, 'brick', 'x', z1, x0, x1, 0, floor, 0.24, 1, 0.75, [door(x - 2.4), win(x + 2.4, 0.9)]);
    wall(g, 'brick', 'x', z0, x0, x1, 0, floor, 0.24, 1, 0.75, [door(x + 2.6), win(x - 2.6, 0.9)]);
    wall(g, 'brick', 'z', x0, z0, z1, 0, floor, 0.24, 1, 0.75, [win(z - 2, 0.9), win(z + 2, 0.9)]);
    wall(g, 'brick', 'z', x1, z0, z1, 0, floor, 0.24, 1, 0.75, [win(z + 1.5, 0.9)]);
    const gab = (u: number) => ridge - (Math.abs(u - z) / (l / 2)) * (ridge - eave) - 0.06;
    wall(g, 'siding', 'x', z1, x0, x1, floor, eave, 0.14, 1.4, 0.47, [
      win(x - 2.6, floor + 0.9),
      win(x + 2.6, floor + 0.9),
    ]);
    wall(g, 'siding', 'x', z0, x0, x1, floor, eave, 0.14, 1.4, 0.47, [
      win(x - 2.6, floor + 0.9),
      win(x + 2.6, floor + 0.9),
    ]);
    wall(g, 'siding', 'z', x0, z0, z1, floor, gab, 0.14, 0.75, 0.47, [
      { a: z - 0.7, b: z + 0.7, y0: floor, y1: floor + 2.2 },
    ]);
    wall(g, 'siding', 'z', x1, z0, z1, floor, gab, 0.14, 0.75, 0.47, [win(z, floor + 0.9)]);
    gable(g, 'shingle', 'x', x, z, l / 2, w, eave, ridge, 0.45, 1.5, 3);
    box(g, 'beam', [x, ridge - 0.14, z], [w / 2, 0.12, 0.1]);
    // Upper floor leaves a stairwell along the east wall.
    for (let i = 0; i < 7; i++)
      for (let k = 0; k < 6; k++) {
        const px = x0 + 0.15 + ((i + 0.5) * (w - 0.3)) / 7,
          pz = z0 + 0.15 + ((k + 0.5) * (l - 0.3)) / 6;
        if (i === 6 && k >= 1 && k <= 4) continue;
        box(g, 'floor', [px, floor, pz], [(w - 0.3) / 14, 0.07, (l - 0.3) / 12]);
      }
    ramp(g, 'floor', [x1 - 0.95, 0, z + 2.95], [x1 - 0.95, floor + 0.07, z - 2.95], 1.3, 6);
    wall(g, 'plaster', 'z', x + 0.6, z0 + 0.15, z1 - 0.15, 0, floor - 0.07, 0.12, 0.95, 0.98, [
      { a: z - 0.7, b: z + 0.7, y0: 0, y1: 2.2 },
    ]);
    wall(g, 'plaster', 'x', z - 0.6, x0 + 0.15, x + 0.6, floor + 0.07, eave, 0.1, 0.95, 0.92, [
      { a: x - 2.4, b: x - 1.1, y0: floor, y1: floor + 2.15 },
    ]);
    // West balcony: the zip line lands here.
    for (let k = 0; k < 3; k++) box(g, 'floor', [x0 - 0.85, floor, z - 1.2 + k * 1.2], [0.8, 0.06, 0.6]);
    for (const dz of [-1.7, 1.7]) box(g, 'beam', [x0 - 1.55, floor / 2, z + dz], [0.09, floor / 2, 0.09]);
    for (const dz of [-1.75, 1.75]) box(g, 'fence', [x0 - 0.85, floor + 0.55, z + dz], [0.75, 0.45, 0.03]);
    lamps.push([x - 2.6, 2.6, z + 1], [x + 2.4, floor + 2.4, z]);
    for (const [k, dx, dy, dz, yaw] of [
      ['chair', -3.4, 0.52, 1.4, 0.5],
      ['chair', -1.6, 0.52, 1.8, 2.2],
      ['crate', -3.6, 0.42, -2.8, 0],
      ['cardboard', -3.6, 1.0, -2.8, 0.3],
      ['cardboard', -1.5, 0.2, -3.4, 1],
      ['jerrycan', 1.4, 0.25, 3.6, 0.4],
      ['propane', 1.4, 0.3, -3.6, 0],
      ['chair', -3, floor + 0.6, 2.4, 1],
      ['crate_small', 1.8, floor + 0.32, 2.8, 0.2],
      ['military', -4, floor + 0.4, -3, 0],
      ['cardboard', 2, floor + 0.3, -3, 2],
    ] as const)
      props.push({ kind: k, p: [x + dx, dy, z + dz], yaw });
  }
  {
    // ---------- Shed: corrugated iron, open to the west
    const { x, z, w, l, h } = SHED,
      g = 'shed',
      x0 = x - w / 2,
      x1 = x + w / 2,
      z0 = z - l / 2,
      z1 = z + l / 2;
    for (const px of [x0 + 0.1, x, x1 - 0.1])
      for (const pz of [z0 + 0.1, z1 - 0.1]) box(g, 'beam', [px, h / 2, pz], [0.09, h / 2, 0.09]);
    wall(g, 'iron', 'x', z0, x0, x1, 0, h, 0.05, 0.9, 1.55, [{ a: x - 0.7, b: x + 0.7, y0: 0, y1: 2.2 }]);
    wall(g, 'iron', 'x', z1, x0, x1, 0, h, 0.05, 0.9, 1.55);
    wall(g, 'iron', 'z', x1, z0, z1, 0, h, 0.05, 0.9, 1.55, [{ a: z - 1, b: z + 1, y0: 1.2, y1: 2.2 }]);
    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 4; k++)
        box(
          g,
          'iron',
          [x0 - 0.3 + ((i + 0.5) * (w + 0.6)) / 6, h + 0.05, z0 - 0.3 + ((k + 0.5) * (l + 0.6)) / 4],
          [(w + 0.6) / 12, 0.04, (l + 0.6) / 8],
        );
    lamps.push([x, 2.8, z]);
    for (const [k, dx, dz, yaw] of [
      ['barrel_red', 3.6, 2.6, 0],
      ['barrel', 2.9, 2.7, 1],
      ['propane', 3.7, 1.8, 0],
      ['tyre', 1, 2.7, 0],
      ['tyre', 1.1, 2.1, 1],
      ['crate', -2.5, 2.5, 0.1],
      ['crate_small', -1.4, 2.7, 0.4],
      ['jerrycan', 3.8, -2.5, 1],
      ['ladder', 0, 0, 0],
      ['milk_crate', 2.6, -2.7, 0.3],
      ['military', 3.3, -1.2, 1.5],
    ] as const)
      props.push({ kind: k, p: k === 'ladder' ? [x - 3, 1.72, z0 + 0.25] : [x + dx, 0.5, z + dz], yaw });
  }
  {
    // ---------- Silo: concrete staves, climbable, top platform is the zip start
    const { x, z, r, h } = SILO,
      g = 'silo',
      n = 16,
      rows = 6;
    for (let k = 0; k < rows; k++)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        if (k === 0 && i === 4) continue; // crawl-in hatch facing the yard (+z)
        box(
          g,
          'concrete',
          [x + Math.sin(a + Math.PI / 2 - Math.PI / 2) * r, ((k + 0.5) * h) / rows, z + Math.cos(a) * r],
          [Math.tan(Math.PI / n) * r + 0.02, h / rows / 2, 0.12],
          { q: qAxis([0, 1, 0], a), anchor: k === 0 },
        );
      }
    for (let i = -2; i <= 2; i++)
      for (let k = -2; k <= 2; k++)
        if (Math.hypot(i, k) < 2.9) box(g, 'floor', [x + i * 1.2, h + 0.06, z + k * 1.2], [0.6, 0.06, 0.6]);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      if (i === 0 || i === 1 || i === 2 || i === 15) continue;
      box(g, 'iron', [x + Math.sin(a) * 2.95, h + 0.55, z + Math.cos(a) * 2.95], [0.56, 0.42, 0.03], {
        q: qAxis([0, 1, 0], a),
      });
    }
    climbs.push({ p: [x, h / 2 + 0.5, z + r + 0.5], h: [0.5, h / 2 + 0.6, 0.5], n: [0, 0, 1] });
  }
  {
    // ---------- Hay barn in the east field: posts and a roof, no walls. The loft at its south end starts a zip line.
    const { x, z, w, l, eave, ridge, loft } = HAYBARN,
      g = 'haybarn',
      z0 = z - l / 2,
      z1 = z + l / 2;
    for (let i = 0; i <= 3; i++) {
      const pz = z0 + 0.2 + ((l - 0.4) * i) / 3;
      for (const s of [-1, 1]) box(g, 'beam', [x + s * (w / 2 - 0.2), eave / 2, pz], [0.13, eave / 2, 0.13]);
      box(g, 'beam', [x, eave - 0.12, pz], [w / 2 - 0.2, 0.11, 0.1]);
      box(g, 'beam', [x, (eave + ridge) / 2 - 0.02, pz], [0.1, (ridge - eave) / 2 - 0.02, 0.1]);
    }
    for (const s of [-1, 1]) box(g, 'beam', [x + s * (w / 2 - 0.2), eave - 0.02, z], [0.1, 0.08, l / 2]);
    box(g, 'beam', [x, ridge - 0.12, z], [0.1, 0.12, l / 2]);
    gable(g, 'metalroof', 'z', x, z, w / 2, l, eave, ridge, 0.5, 1.4, 3);
    const back = z0 + 0.2 + ((l - 0.4) * 2) / 3;
    for (const pz of [back, z1 - 0.2]) box(g, 'beam', [x, loft - 0.16, pz], [w / 2 - 0.2, 0.1, 0.1]);
    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 3; k++) {
        const d = (z1 - back) / 3;
        box(g, 'floor', [x - w / 2 + 0.35 + ((i + 0.5) * (w - 0.7)) / 6, loft, back + (k + 0.5) * d], [(w - 0.7) / 12, 0.06, d / 2]); // prettier-ignore
      }
    climbs.push({ p: [x + 1.6, loft / 2 + 0.3, back - 0.5], h: [0.5, loft / 2 + 0.45, 0.45], n: [0, 0, -1] });
    for (const [k, dx, dy, dz, yaw] of [
      ['hay', -2.9, 0.3, -4.6, 0],
      ['hay', -1.6, 0.3, -4.7, 0.1],
      ['hay', -2.3, 0.85, -4.6, 0.1],
      ['hay', 2.8, 0.3, -1.2, 1.5],
      ['hay', 2.7, 0.85, -1.2, 1.4],
      ['hay', -3, 0.3, 1.4, 1.5],
      ['hay', -2.6, loft + 0.36, 3.4, 0.2],
      ['wine_barrel', 3.2, 0.5, -4.8, 0],
      ['pie', 2.6, loft + 0.12, 3.6, 0],
      ['ammo', -3.3, loft + 0.26, 5.3, 0.6],
    ] as const)
      props.push({ kind: k, p: [x + dx, dy, z + dz], yaw });
  }
  {
    // ---------- Yard: stone walls, fences, bounds
    const stone = (axis: 'x' | 'z', at: number, a: number, b: number) =>
      wall('yard' + at + a, 'stone', axis, at, a, b, 0, 1.05, 0.45, 1.1, 1.05);
    stone('x', 7.5, -4, 3);
    stone('z', 7.5, -4, 1.5);
    stone('x', -7.5, -4.5, 1);
    stone('z', 3, 11, 17);
    stone('x', 20, -14, -8);
    stone('x', -21, 10, 16);
    stone('x', 17, 42, 48);
    stone('z', 53, 9, 14);
    stone('x', -22, 44, 50);
    const fence = (axis: 'x' | 'z', at: number, a: number, b: number) => {
      const n = Math.round((b - a) / 2.4),
        g = 'fence' + axis + at + a,
        s = (b - a) / n;
      const P = (u: number, y: number): V3 => (axis === 'x' ? [u, y, at] : [at, y, u]);
      for (let i = 0; i <= n; i++) box(g, 'fence', P(a + i * s, 0.65), [0.07, 0.65, 0.07], { hp: 70 });
      for (let i = 0; i < n; i++)
        for (const y of [0.45, 0.85, 1.18])
          box(g, 'fence', P(a + (i + 0.5) * s, y), axis === 'x' ? [s / 2, 0.07, 0.025] : [0.025, 0.07, s / 2]);
    };
    fence('x', -31.6, -37.6, 57.6);
    fence('x', 31.6, -37.6, 57.6);
    fence('z', -37.6, -31.6, 31.6);
    fence('z', 57.6, -31.6, 31.6);
    // Between the yard and the east field, with gaps at the drive and on the path to the hay barn.
    fence('z', 37.6, -31.6, -12);
    fence('z', 37.6, -8.4, 3);
    fence('z', 37.6, 10, 31.6);
    fence('x', 25, -30, -12);
    fence('z', 27, -28, -14);
    fence('x', 24, 2, 11);
    for (const [px, pz, hx, hz] of [
      [10, -32.2, 49, 0.5],
      [10, 32.2, 49, 0.5],
      [-38.2, 0, 0.5, 33],
      [58.2, 0, 0.5, 33],
    ])
      box('bounds', 'invisible', [px, 10, pz], [hx, 10, hz], { anchor: true });
    for (const [k, px, py, pz, yaw] of [
      ['hay', -2, 0.3, 13, 0.2],
      ['hay', -0.7, 0.3, 13.2, 0.3],
      ['hay', -1.3, 0.85, 13.1, 0.2],
      ['hay', 9, 0.3, 3, 1.2],
      ['hay', 9.2, 0.3, 4.4, 1.4],
      ['hay', -4, 0.3, -12, 0.6],
      ['hay', -26, 0.3, 14, 0],
      ['hay', -26, 0.3, 14.7, 0],
      ['hay', -26, 0.85, 14.3, 0.1],
      ['hay', 28, 0.3, 3, 1],
      ['hay', 28.6, 0.3, 4.2, 1.3],
      ['crate', 1.5, 0.42, -2, 0.2],
      ['crate', 1.6, 1.25, -2, 0.5],
      ['crate', 3, 0.42, -1.4, 1],
      ['crate', -24, 0.42, -10, 0.3],
      ['crate', 27, 0.42, -4, 0.8],
      ['crate_small', 0, 0.25, 2.6, 0.3],
      ['barrel_red', 4, 0.5, 5.8, 0],
      ['barrel_red', -5, 0.5, -9, 0],
      ['barrel_red', 24, 0.5, 10, 0],
      ['barrel', 3.2, 0.5, 5.7, 0],
      ['barrel', -24, 0.5, 6, 0],
      ['barrel', 8, 0.5, -16, 0],
      ['propane', 10.4, 0.3, -3.4, 0],
      ['tyre', 7, 0.15, 17, 0],
      ['tyre', 7.1, 0.36, 17, 0],
      ['tyre', -8, 0.15, -14, 0],
      ['wine_barrel', 12, 0.5, -3.6, 0],
      ['ladder', 10.9, 1.72, -13, 0],
      ['bucket', -7, 0.2, -2.4, 0],
      ['milk_crate', 6, 0.2, 9, 1],
      ['military', -20, 0.35, 17, 0.2],
      ['military', 20, 0.35, -19, 1.2],
      ['stepladder', 6.5, 0.7, 12, 0.4],
      ['bomb', -1, 0.2, 4.4, 0],
      // Food and ammo to find: some in the open, the best of it out of the way.
      ['apple', 2.8, 0.92, -1.5, 0],
      ['apple', 3.2, 0.92, -1.2, 0],
      ['apple', -24.2, 0.92, -10, 0],
      ['apple', -23.8, 0.92, -9.9, 0],
      ['apple', 26.8, 0.92, -4, 0],
      ['apple', 27.2, 0.92, -4.1, 0],
      ['milk', -15.9, 0.72, 2.1, 0],
      ['milk', 13.6, 1.16, -7.7, 0],
      ['pie', -19.2, 1.18, 7.8, 0],
      ['pie', 13.6, 0.88, -11.5, 0],
      ['pie', -1, 9.8, -19, 0],
      ['ammo', -12.7, 3.3, -8, 0.4],
      ['ammo', 19.1, 3.2, -9.6, 1.2],
      ['ammo', 14.3, 0.94, 17.2, 0.2],
      // One shovel on the way out of each spawn, one in the middle.
      ['shovel', -20, 0.66, 17, 0.3],
      ['shovel', 20, 0.66, -19, 1.3],
      ['shovel', 0, 0.52, 2.6, 1.9],
      // The east field: cover on the way across, and a reason to go.
      ['hay', 44, 0.3, 6, 0.4],
      ['hay', 52.5, 0.3, 21, 1.1],
      ['hay', 42.5, 0.3, 25, 0.2],
      ['crate', 53.5, 0.42, -25, 0.3],
      ['apple', 53.3, 0.92, -25, 0],
      ['apple', 53.7, 0.92, -24.9, 0],
      ['milk', 45, 1.19, 17, 0],
      ['military', 47, 0.35, 24, 0.5],
      ['ammo', 47, 0.72, 24, 0.7],
      ['barrel_red', 51, 0.5, 2.5, 0],
    ] as const)
      props.push({ kind: k, p: [px, py, pz], yaw });
  }
  void R;
  {
    // ---------- Parked car: collision only (the covered_car model is scenery drawn at `car`). Keep last so piece ids stay stable.
    const q = qAxis([0, 1, 0], CAR.yaw),
      at = (y: number, dz: number): V3 => add([CAR.p[0], y, CAR.p[2]], qRot(q, [0, 0, dz]));
    box('car', 'car', at(0.45, 0), [0.88, 0.45, 2.15], { q, anchor: true });
    box('car', 'car', at(1.13, 0.15), [0.72, 0.27, 1.15], { q, anchor: true });
  }
  const sp = (x: number, z: number, yaw: number): Spawn => ({ p: [x, 0.02, z], yaw });
  return {
    pieces,
    climbs,
    props,
    lamps,
    // Potatoes on each team's half; ammo with a bomb in between and in the east field.
    stashes: [
      ...[-24, -21, 21, 24].map(x => ({ x, z: Math.sign(x) * 25, kinds: ['potato', 'potato', 'potato'] as const })),
      { x: -8, z: 23, kinds: ['ammo', 'bomb'] },
      { x: 4, z: -26, kinds: ['ammo', 'bomb'] },
      { x: 47.5, z: 12.5, kinds: ['ammo', 'bomb'] },
    ],
    zips: [
      {
        id: 0,
        a: [SILO.x + 1.6, SILO.h + 2.9, SILO.z + 1.8],
        b: [HOUSE.x - HOUSE.w / 2 - 1.0, HOUSE.floor + 2.7, HOUSE.z],
      },
      { id: 1, a: [BARN.x, 6.75, BARN.z + BARN.l / 2 + 0.5], b: [SHED.x - SHED.w / 2 - 1.2, 3.0, SHED.z + 1] },
      { id: 2, a: [HAYBARN.x, 5.35, HAYBARN.z + HAYBARN.l / 2 + 0.5], b: [25, 2.9, 10] },
    ],
    spawns: [
      [sp(-31, 20, -0.8), sp(-33, 16, -0.9), sp(-28, 23, -0.7)],
      [sp(31, -22, 2.3), sp(33, -18, 2.2), sp(28, -25, 2.4)],
    ],
    car: CAR,
  };
}
