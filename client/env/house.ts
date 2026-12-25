/** Everything that makes the farmhouse look lived in. Nothing here collides, so it stays thin, high up or flat on a surface,
 *  and every item names the building pieces it hangs on. */
import { type GameMap, type Mat, type Piece, HOUSE } from '../../shared/map.ts';
import { type Quat, type V3, QID, add, qAxis, qRot, rng } from '../../shared/math.ts';
import { FLAG } from './boxes.ts';
import type { Cell, Decor } from './decor.ts';

type Put = (m: Mat, p: V3, h: V3, q?: Quat, parents?: number[], grain?: number, uv?: V3, flag?: number) => void;
type Frame = (
  axis: 'x' | 'z',
  c: number,
  plane: number,
  y0: number,
  y1: number,
  hw: number,
  depth: number,
  m: Mat,
  sill: boolean,
  mullion: boolean,
) => void;

/** Which way a house wall runs. Cells beside openings can be narrower than the wall is thick, so size alone misleads. */
export const runsAlongX = (o: Piece): boolean =>
  o.mat === 'plaster' ? o.p[1] > HOUSE.floor : Math.abs(Math.abs(o.p[2] - HOUSE.z) - HOUSE.l / 2) < 0.02;

export function dressHouse(map: GameMap, put: Put, frame: Frame, decor: Decor): void {
  const { x, z, w, l, floor, eave, ridge } = HOUSE,
    X0 = x - w / 2,
    X1 = x + w / 2,
    Z0 = z - l / 2,
    Z1 = z + l / 2,
    UP = floor + 0.07,
    MID = x + 0.6, // partition below
    MIDZ = z - 0.6, // partition above
    CEIL = floor - 0.07,
    R = rng(12),
    mine = map.pieces.filter(p => p.group === 'house');
  const on = (p: V3, r = 0.1, mats?: Mat[]) =>
    mine
      .filter(
        o =>
          o.mat !== 'glass' &&
          (!mats || mats.includes(o.mat)) &&
          Math.abs(o.p[0] - p[0]) < o.h[0] + r &&
          Math.abs(o.p[1] - p[1]) < o.h[1] + r &&
          Math.abs(o.p[2] - p[2]) < o.h[2] + r,
      )
      .map(o => o.id);
  const floors: Mat[] = ['floor'];
  /** Interior faces of a wall piece: which way they look and how far from the piece's centre they are. */
  const faces = (o: Piece): { alongX: boolean; s: number; d: number }[] => {
    if (o.mat !== 'brick' && o.mat !== 'siding' && o.mat !== 'plaster') return [];
    const alongX = runsAlongX(o),
      t = alongX ? o.h[2] : o.h[0],
      off = alongX ? o.p[2] - z : o.p[0] - x;
    if (o.mat === 'plaster') return [-1, 1].map(s => ({ alongX, s, d: t }));
    return [{ alongX, s: -Math.sign(off), d: o.mat === 'brick' ? t + 0.016 : t - 0.025 }];
  };
  const stairs = (px: number, pz: number) => px > X1 - 1.7 && Math.abs(pz - z) < 3; // no floor upstairs here
  for (const o of mine) {
    for (const { alongX, s, d } of faces(o)) {
      const at = (y: number, out: number): V3 =>
          alongX ? [o.p[0], y, o.p[2] + s * (d + out)] : [o.p[0] + s * (d + out), y, o.p[2]],
        H = (y: number, t: number, grow = 0): V3 => (alongX ? [o.h[0] + grow, y, t] : [t, y, o.h[2] + grow]),
        low = o.p[1] - o.h[1],
        high = o.p[1] + o.h[1],
        north = alongX && o.p[2] < z;
      if (o.mat === 'brick')
        put('plaster', at(o.p[1], -0.009), H(o.h[1], 0.008), QID, [o.id], undefined, undefined, FLAG.skin);
      const ground = low < 0.05,
        first = Math.abs(low - floor) < 0.1;
      if ((ground || first) && !(first && stairs(o.p[0], o.p[2]) && !alongX)) {
        put('siding', at((first ? UP : 0) + 0.075, 0.011), H(0.075, 0.011), QID, [o.id], alongX ? 0 : 2);
        put('siding', at((first ? UP : 0) + 0.158, 0.007), H(0.01, 0.007), QID, [o.id], alongX ? 0 : 2);
      }
      const parlour = high < 3.05 && (o.mat === 'plaster' ? s < 0 : o.p[0] < MID);
      if (parlour) {
        if (low < 0.86 && high > 0.86) put('siding', at(0.862, 0.014), H(0.024, 0.015), QID, [o.id], alongX ? 0 : 2);
        if (low < 2.5 && high > 2.5) put('siding', at(2.5, 0.011), H(0.02, 0.012), QID, [o.id], alongX ? 0 : 2);
      }
      if (high > CEIL - 0.1 && high < 3.05)
        put('siding', at(CEIL - 0.04, 0.014), H(0.04, 0.016), QID, [o.id], alongX ? 0 : 2);
      // dust and leaves gather where floor meets wall
      const y = first ? UP : 0.016,
        len = 2 * (alongX ? o.h[0] : o.h[2]),
        side: V3 = alongX ? [0, 0, s] : [s, 0, 0],
        inHall = !alongX && Math.abs(o.p[0] - X1) < 0.3;
      if ((ground || (first && !stairs(o.p[0], o.p[2]))) && !inHall) {
        const kind: Cell = R() < 0.32 ? 'leaves' : 'dust',
          deep = kind === 'leaves' ? 0.3 + R() * 0.3 : 0.24,
          c = at(y + 0.004 + R() * 0.003, 0.02 + deep / 2);
        if (R() < 0.8 || north)
          decor.quad(kind, c, [0, 1, 0], side, len * 1.02, deep, [
            o.id,
            ...(first ? on(c, 0.02, floors).slice(0, 1) : []),
          ]);
      }
    }
    if (o.mat === 'floor' && o.q === QID && Math.abs(o.p[1] - floor) < 0.01 && o.p[0] > X0) {
      // joists, notched under the boards
      for (const u of [-0.5, 0.5])
        put('beam', [o.p[0] + u * o.h[0], CEIL - 0.065, o.p[2]], [0.035, 0.07, o.h[2]], QID, [o.id], 2);
    }
    if (o.mat === 'shingle') {
      // boards and rafters on the underside of the roof
      const inside = (dz: number): V3 => add(o.p, qRot(o.q, [0, -0.062, dz]));
      put('fence', inside(0), [o.h[0], 0.011, o.h[2]], o.q, [o.id], 0);
      for (const u of [-0.5, 0.5])
        put('beam', add(o.p, qRot(o.q, [u * o.h[0], -0.125, 0])), [0.032, 0.055, o.h[2] + 0.01], o.q, [o.id], 2);
    }
  }
  // Collar ties nailed to every rafter pair hold the roof together, well above head height.
  for (const o of mine.filter(p => p.mat === 'shingle' && p.p[2] > z && p.p[1] > ridge - 1)) {
    const tx = o.p[0] + o.h[0] / 2 + 0.05,
      ty = ridge - 0.95,
      half = ((ridge - ty) / (ridge - eave)) * (l / 2) - 0.12,
      ends = [-1, 1].flatMap(k => on([tx, ty, z + k * half], 0.2, ['shingle']).slice(0, 1));
    if (Math.abs(tx - x) < w / 2 - 0.2) put('beam', [tx, ty - 0.05, z], [0.02, 0.055, half], QID, ends, 2);
  }
  put('beam', [x, ridge - 0.075, z], [w / 2 + 0.3, 0.045, 0.17], QID, on([x, ridge - 0.14, z], 0.05, ['beam']), 0);
  // ---- openings inside
  frame('z', z, MID, 0, 2.2, 0.7, 0.075, 'siding', false, false);
  frame('x', x - 1.75, MIDZ, UP, floor + 2.15, 0.65, 0.065, 'siding', false, false);
  const wallAt = (p: V3) => on(p, 0.13, ['brick', 'siding', 'plaster']).slice(0, 2);
  // ---- windows: rail and a pair of drapes, drawn well clear of the glass
  const window = (axis: 'x' | 'z', c: number, plane: number, base: number, tint: string) => {
    const s = axis === 'x' ? Math.sign(z - plane) : Math.sign(x - plane),
      top = base + 1.25 + 0.17,
      inset = base > 2 ? 0.24 : 0.29, // clear of the sill
      P = (u: number, y: number, out: number): V3 => (axis === 'x' ? [u, y, plane + s * out] : [plane + s * out, y, u]),
      n: V3 = axis === 'x' ? [0, 0, s] : [s, 0, 0],
      head = wallAt(P(c, top - 0.05, 0));
    put(
      'beam',
      P(c, top, inset),
      axis === 'x' ? [0.86, 0.014, 0.014] : [0.014, 0.014, 0.86],
      QID,
      head,
      axis === 'x' ? 0 : 2,
    );
    for (const u of [-0.8, 0.8]) put('beam', P(c + u, top, inset / 2 + 0.03), axis === 'x' ? [0.012, 0.012, inset / 2] : [inset / 2, 0.012, 0.012], QID, head); // prettier-ignore
    for (const u of [-1, 1])
      decor.curtain(P(c + u * 0.66, top - 0.005, inset + 0.01), n, 0.4 + R() * 0.06, 1.62 + R() * 0.05, [...head, ...wallAt(P(c + u * 0.75, top - 0.4, 0))], tint); // prettier-ignore
  };
  window('x', x - 2.6, Z0, 0.9, '#8c6a5a');
  window('z', z - 2, X0, 0.9, '#8c6a5a');
  window('z', z + 2, X0, 0.9, '#8c6a5a');
  window('x', x + 2.4, Z1, 0.9, '#a39a80');
  for (const pl of [Z0, Z1])
    for (const c of [x - 2.6, x + 2.6]) window('x', c, pl, floor + 0.9, pl === Z0 ? '#7f8a86' : '#a89c84');
  // ---- pictures, and the pale ghosts of pictures long gone
  const hang = (
    cell: Cell,
    axis: 'x' | 'z',
    u: number,
    y: number,
    face: number,
    s: number,
    pw: number,
    ph: number,
    tilt = 0,
  ) => {
    const P = (a: number, b: number, out: number): V3 =>
        axis === 'x' ? [a, b, face + s * out] : [face + s * out, b, a],
      n: V3 = axis === 'x' ? [0, 0, s] : [s, 0, 0],
      turn = qAxis(n, tilt),
      par = wallAt(P(u, y, -0.05)),
      put4 = (a: number, b: number, ha: number, hb: number) => {
        const o = qRot(turn, axis === 'x' ? [a, b, 0] : [0, b, a]);
        put(
          'beam',
          add(P(u, y, 0.014), o),
          axis === 'x' ? [ha, hb, 0.013] : [0.013, hb, ha],
          turn,
          par,
          ha > hb ? (axis === 'x' ? 0 : 2) : 1,
        );
      };
    if (cell === 'pale' || cell === 'calendar' || cell === 'paper') {
      decor.quad(cell, P(u, y, 0.004), n, qRot(turn, [0, 1, 0]), pw, ph, par);
      return;
    }
    decor.quad(cell, P(u, y, 0.012), n, qRot(turn, [0, 1, 0]), pw, ph, par);
    put4(0, ph / 2 + 0.012, pw / 2 + 0.036, 0.018);
    put4(0, -ph / 2 - 0.012, pw / 2 + 0.036, 0.018);
    put4(pw / 2 + 0.012, 0, 0.018, ph / 2);
    put4(-pw / 2 - 0.012, 0, 0.018, ph / 2);
  };
  const west = X0 + 0.137,
    south = Z1 - 0.137,
    north = Z0 + 0.137,
    part = MID - 0.06,
    hall = MID + 0.06;
  hang('hills', 'z', z + 0.1, 1.66, west, 1, 0.82, 0.56, -0.03);
  hang('pale', 'z', z - 0.78, 1.72, west, 1, 0.42, 0.52);
  hang('portrait', 'z', z + 1.75, 1.7, part, -1, 0.4, 0.51, 0.02);
  hang('plant', 'z', z + 2.55, 1.66, part, -1, 0.34, 0.43);
  hang('pale', 'z', z + 3.35, 1.7, part, -1, 0.62, 0.5);
  hang('barn', 'z', z - 2.2, 1.7, part, -1, 0.74, 0.5, 0.06);
  hang('pale', 'z', z - 3.2, 1.66, part, -1, 0.44, 0.56);
  hang('calendar', 'x', x - 1.1, 1.62, south, -1, 0.3, 0.42, 0.04);
  hang('paper', 'z', z + 2.9, 1.5, hall, 1, 0.4, 0.4, -0.05);
  const upS = MIDZ + 0.05,
    upN = MIDZ - 0.05;
  hang('hills', 'x', x - 3.6, floor + 1.7, upS, 1, 0.7, 0.48, 0.05);
  hang('pale', 'x', x - 0.35, floor + 1.72, upS, 1, 0.5, 0.6);
  hang('portrait', 'x', x - 3.9, floor + 1.66, upN, -1, 0.38, 0.48, -0.04);
  hang('pale', 'x', x - 0.3, floor + 1.7, upN, -1, 0.62, 0.48);
  hang('plant', 'z', z + 2.4, floor + 1.6, X0 + 0.047, 1, 0.36, 0.46, 0.03);
  hang('paper', 'z', z - 2.6, floor + 1.5, X0 + 0.047, 1, 0.42, 0.42, 0.1);
  hang('barn', 'z', z + 2.0, floor + 1.7, X1 - 0.047, -1, 0.6, 0.41, -0.02);
  // ---- shelves
  const glass = ['#4f6a58', '#8a6a3a', '#b9b3a0', '#6d3a26', '#3f4f5a', '#a78f5e'],
    spines = ['#5a2a20', '#2f3f3a', '#6e5a36', '#3a3040', '#7d6a4c'];
  const shelf = (axis: 'x' | 'z', u: number, y: number, face: number, s: number, half: number, books: boolean) => {
    const P = (a: number, b: number, out: number): V3 =>
        axis === 'x' ? [a, b, face + s * out] : [face + s * out, b, a],
      par = wallAt(P(u, y, -0.05));
    put('floor', P(u, y, 0.095), axis === 'x' ? [half, 0.012, 0.09] : [0.09, 0.012, half], QID, par);
    for (const k of [-0.75, 0.75]) {
      put(
        'beam',
        P(u + k * half, y - 0.075, 0.014),
        axis === 'x' ? [0.014, 0.07, 0.012] : [0.012, 0.07, 0.014],
        QID,
        par,
        1,
      );
      put('beam', P(u + k * half, y - 0.06, 0.07), axis === 'x' ? [0.011, 0.011, 0.075] : [0.075, 0.011, 0.011], qAxis(axis === 'x' ? [1, 0, 0] : [0, 0, 1], axis === 'x' ? -s * 0.75 : s * 0.75), par); // prettier-ignore
    }
    for (let a = -half + 0.07; a < half - 0.07;) {
      if (R() < 0.22) {
        a += 0.09 + R() * 0.12;
        continue;
      }
      if (books && a < 0.1) {
        const t = 0.013 + R() * 0.014,
          hh = 0.085 + R() * 0.04;
        decor.book(
          P(u + a, y + 0.012 + hh, 0.085),
          axis === 'x' ? [t, hh, 0.06] : [0.06, hh, t],
          0,
          spines[(R() * 5) | 0],
          par,
        );
        a += t * 2 + 0.002;
      } else {
        const r = 0.032 + R() * 0.024;
        decor.jar(P(u + a + r, y + 0.012, 0.07 + R() * 0.05), r, 0.11 + R() * 0.12, glass[(R() * 6) | 0], par);
        a += r * 2 + 0.015 + R() * 0.03;
      }
    }
  };
  shelf('x', x - 0.75, 1.52, north, 1, 0.52, true);
  shelf('x', x - 0.75, 1.9, north, 1, 0.4, false);
  shelf('z', z - 2.6, 1.45, hall, 1, 0.62, false);
  shelf('z', z - 2.6, 1.82, hall, 1, 0.62, false);
  shelf('x', x + 0.0, floor + 1.55, Z0 + 0.047, 1, 0.5, true);
  shelf('x', x - 4.3, floor + 1.5, Z1 - 0.047, -1, 0.5, false);
  // ---- on the floor and in the corners
  decor.quad('rug', [x - 2.5, 0.019, z - 0.35], [0, 1, 0], [0.09, 0, -1], 3.1, 2.1, []);
  decor.quad('mat', [x - 2.35, 0.019, Z1 - 0.72], [0, 1, 0], [-0.05, 0, -1], 0.95, 0.58, []);
  decor.quad('mat', [x + 2.6, 0.019, Z0 + 0.72], [0, 1, 0], [0.07, 0, 1], 0.95, 0.58, []);
  {
    const c: V3 = [x - 2.9, UP + 0.004, z + 1.9];
    decor.quad('rug', c, [0, 1, 0], [1, 0, 0.14], 2.2, 1.5, on(c, 0.02, floors));
  }
  const web = (p: V3, n: V3, up: V3, s: number) => decor.quad('web', p, n, up, s, s, on(p, 0.3, ['brick', 'siding', 'plaster']).slice(0, 1)); // prettier-ignore
  web([X0 + 0.55, CEIL - 0.42, Z0 + 0.32], [0, 0, 1], [0, 1, 0], 0.7);
  web([MID - 0.42, CEIL - 0.42, Z1 - 0.3], [0, 0, -1], [0, 1, 0], 0.7);
  web([hall + 0.38, CEIL - 0.4, Z0 + 0.3], [0, 0, 1], [0, 1, 0], 0.6);
}
