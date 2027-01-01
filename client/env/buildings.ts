import * as THREE from 'three';
import type { Assets } from '../api.ts';
import { type GameMap, type Mat, BARN, HOUSE, NOT_DRAWN, SHED, SILO } from '../../shared/map.ts';
import { type Quat, type V3, QID, qAxis, qMul, qRot, add, rng, sub, len, norm, scale } from '../../shared/math.ts';
import { BoxBatch, FLAG, grainOf, makeLooks, uvOffset } from './boxes.ts';
import { createDecor } from './decor.ts';
import { dressHouse, runsAlongX } from './house.ts';

export interface Buildings {
  group: THREE.Group;
  kill(id: number): void;
  restore(dead: Set<number>): void;
  looks: Record<Mat, THREE.MeshStandardMaterial>;
  flush(): void;
}
interface Ref {
  b: BoxBatch;
  i: number;
  h: V3;
}
export function createBuildings(map: GameMap, assets: Assets): Buildings {
  const looks = makeLooks(assets),
    group = new THREE.Group(),
    refs: Ref[][] = map.pieces.map(() => []),
    R = rng(5),
    batches = new Map<string, BoxBatch>();
  const caps: Partial<Record<Mat, number>> = {};
  for (const p of map.pieces) caps[p.mat] = (caps[p.mat] ?? 0) + 1;
  const batch = (m: Mat) => {
    let b = batches.get(m);
    if (!b) {
      b = new BoxBatch((caps[m] ?? 0) + 1800, looks[m]);
      if (m === 'glass') b.mesh.castShadow = false;
      batches.set(m, b);
      group.add(b.mesh);
    }
    return b;
  };
  /** parents: the detail disappears when ANY of them dies. */
  const put = (m: Mat, p: V3, h: V3, q: Quat = QID, parents: number[] = [], grain?: number, uv?: V3, flag = 0) => {
    const b = batch(m),
      g = grain ?? grainOf(m, h, q),
      i = b.add(p, q, h, g, uv ?? uvOffset(p, q), R() + flag);
    for (const k of parents) refs[k].push({ b, i, h });
  };
  const at = (p: V3, r = 0.12) =>
    map.pieces
      .filter(
        x =>
          x.mat !== 'glass' &&
          x.mat !== 'invisible' &&
          (() => {
            const d = qRot([-x.q[0], -x.q[1], -x.q[2], x.q[3]], sub(p, x.p));
            return Math.abs(d[0]) < x.h[0] + r && Math.abs(d[1]) < x.h[1] + r && Math.abs(d[2]) < x.h[2] + r;
          })(),
      )
      .slice(0, 1)
      .map(x => x.id);

  put('floor', [HOUSE.x, 0, HOUSE.z], [HOUSE.w / 2, 0.014, HOUSE.l / 2]); // boards at ground level; the sim floor is y = 0
  for (const pc of map.pieces) {
    if (NOT_DRAWN.has(pc.mat)) continue;
    const { p, h } = pc;
    const { q, mat } = pc,
      uv = uvOffset(p, q);
    if (mat === 'beam' || mat === 'fence') {
      uv[0] += R() * 3;
      uv[1] += R() * 3;
      uv[2] += R() * 3;
    }
    if (mat === 'concrete') uv[0] += Math.round((Math.atan2(p[0] - SILO.x, p[2] - SILO.z) * 16) / 6.283) * 1.05;
    if (mat === 'fence') {
      const j = qMul(q, qAxis([h[0] > h[2] ? 0 : 1, 0, h[0] > h[2] ? 1 : 0], (R() - 0.5) * 0.025));
      put(mat, p, [h[0], h[1] * (0.9 + R() * 0.2), h[2]], j, [pc.id], undefined, uv);
      continue;
    }
    if (mat === 'barnboard') {
      const top0 = p[1] + h[1] > BARN.eave + 0.01 && h[0] > h[2]; // a gable cell, to be cut along the roof
      // two or three individual planks per section, each slightly proud or shy, with thin gaps that let light through
      const alongX = h[0] > h[2],
        w = alongX ? h[0] : h[2],
        n = Math.max(1, Math.round(w / 0.115)),
        t = alongX ? h[2] : h[0],
        rise = top0 ? (w * (BARN.ridge - BARN.eave)) / (BARN.w / 2) + 0.12 : 0,
        ends = top0 && !map.pieces.some(o => o.mat === mat && o.p[0] === p[0] && o.p[2] === p[2] && o.p[1] > p[1]);
      for (let i = 0; i < n; i++) {
        const o = -w + ((i + 0.5) * 2 * w) / n,
          d = (R() - 0.5) * 0.022,
          // Boards have shrunk apart, most of all in the sun-baked south gable: that is what throws blades of light into the loft.
          sunny = alongX && p[2] > BARN.z && p[1] > 3.6,
          shrunk = R() < (sunny ? 0.34 : 0.07) && p[1] > 2.4 ? 0.01 + R() * (sunny ? 0.022 : 0.012) : 0,
          hw = w / n - 0.0035 - R() * R() * 0.006 - shrunk,
          top = h[1] - (R() < 0.25 ? R() * 0.012 : 0) + (ends ? rise / 2 : 0);
        put(
          mat,
          [p[0] + (alongX ? o : d), p[1] - (h[1] - top), p[2] + (alongX ? d : o)],
          alongX ? [hw, top, t * 0.55] : [t * 0.55, top, hw],
          q,
          [pc.id],
          1,
          [
            p[0] + (alongX ? o : d) + Math.floor(R() * 8) * 0.2,
            p[1] + R() * 3,
            p[2] + (alongX ? d : o) + Math.floor(R() * 8) * 0.2,
          ],
          ends ? FLAG.barnRoof : 0,
        );
      }
      continue;
    }
    if (mat === 'siding') {
      // overlapping clapboards
      const alongX = runsAlongX(pc),
        n = Math.max(1, Math.round(h[1] / 0.08)),
        t = alongX ? h[2] : h[0],
        c = alongX ? HOUSE.z : HOUSE.x,
        s = Math.sign((alongX ? p[2] : p[0]) - c),
        out = Math.abs((alongX ? p[2] : p[0]) - c) > 2;
      if (out) {
        // The top cell of each gable column grows past the roof line and is cut back to it in the shader.
        const cut =
            !alongX && !map.pieces.some(o => o.mat === mat && o.p[0] === p[0] && o.p[2] === p[2] && o.p[1] > p[1]),
          grow = cut ? ((2 * h[2] * (HOUSE.ridge - HOUSE.eave)) / (HOUSE.l / 2) + 0.14) / 2 : 0,
          flag = cut ? FLAG.houseRoof : 0,
          rows = n + Math.ceil((2 * grow) / 0.16);
        put(
          'plaster',
          [p[0], p[1] + grow, p[2]],
          alongX ? [h[0], h[1], t - 0.025] : [t - 0.025, h[1] + grow, h[2]],
          q,
          [pc.id],
          undefined,
          undefined,
          flag,
        );
        for (let i = 0; i < rows; i++) {
          const y = p[1] - h[1] + ((i + 0.5) * 2 * h[1]) / n,
            tilt = qAxis(alongX ? [1, 0, 0] : [0, 0, 1], (alongX ? -1 : 1) * s * 0.1),
            off = s * (t - 0.008);
          put(
            mat,
            alongX ? [p[0], y, p[2] + off] : [p[0] + off, y, p[2]],
            alongX ? [h[0], h[1] / n + 0.006, 0.011] : [0.011, h[1] / n + 0.006, h[2]],
            tilt,
            [pc.id],
            alongX ? 0 : 2,
            [p[0] + R() * 0.02, y + Math.floor(R() * 8) * 0.1875, p[2]],
            flag,
          );
        }
        continue;
      }
    }
    if (mat === 'stone') {
      put(mat, p, h, q, [pc.id]);
      put(
        mat,
        [p[0], p[1] + h[1] + 0.03, p[2]],
        [h[0] + (h[0] < h[2] ? 0.05 : 0), 0.05, h[2] + (h[2] < h[0] ? 0.05 : 0)],
        qAxis([0, 1, 0], (R() - 0.5) * 0.03),
        [pc.id],
        1,
        [R() * 3, R() * 3, R() * 3],
      );
      continue;
    }
    put(mat, p, h, q, [pc.id], undefined, uv);
    if (mat === 'metalroof' || (mat === 'iron' && h[1] < 0.06)) {
      // standing seams give the sheet a real profile
      const ax = grainOf(mat, h, q),
        w = ax === 0 ? h[2] : h[0],
        n = Math.max(2, Math.round((2 * w) / 0.3));
      for (let i = 0; i < n; i++) {
        const o = -w + ((i + 0.5) * 2 * w) / n;
        put(
          mat,
          add(p, qRot(q, ax === 0 ? [0, h[1] + 0.012, o] : [o, h[1] + 0.012, 0])),
          ax === 0 ? [h[0], 0.016, 0.02] : [0.02, 0.016, h[2]],
          q,
          [pc.id],
          ax,
        );
      }
    }
    if (mat === 'iron' && h[1] >= 0.3) {
      const ax = h[0] > h[2],
        w = ax ? h[0] : h[2],
        n = Math.max(2, Math.round((2 * w) / 0.15));
      if (pc.group === 'shed')
        for (let i = 0; i < n; i++) {
          const o = -w + ((i + 0.5) * 2 * w) / n;
          put(
            mat,
            add(p, ax ? [o, 0, 0] : [0, 0, o]),
            ax ? [0.028, h[1], h[2] + 0.014] : [h[0] + 0.014, h[1], 0.028],
            q,
            [pc.id],
            1,
          );
        }
    }
    if (mat === 'shingle') {
      const n = Math.round((2 * h[2]) / 0.2);
      for (let i = 0; i < n; i++) {
        const o = -h[2] + ((i + 0.5) * 2 * h[2]) / n,
          tilt = qMul(q, qAxis([1, 0, 0], Math.sign(q[0]) * 0.055));
        put(
          mat,
          add(p, qRot(q, [0, h[1] + 0.012, o])),
          [h[0], 0.009, h[2] / n + 0.02],
          tilt,
          [pc.id],
          2,
          add(uvOffset(p, q), [0, 0, o]),
        );
      }
    }
  }
  // ---- openings: frames, sills, doors left ajar
  const frame = (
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
  ) => {
    const P = (u: number, y: number, o = 0): V3 => (axis === 'x' ? [u, y, plane + o] : [plane + o, y, u]),
      H = (u: number, y: number, d: number): V3 => (axis === 'x' ? [u, y, d] : [d, y, u]);
    const side = [
      at(P(c - hw - 0.15, (y0 + y1) / 2), 0.1),
      at(P(c + hw + 0.15, (y0 + y1) / 2), 0.1),
      at(P(c, y1 + 0.15), 0.1),
    ];
    put(m, P(c - hw - 0.03, (y0 + y1) / 2), H(0.05, (y1 - y0) / 2 + 0.08, depth), QID, side[0], 1);
    put(m, P(c + hw + 0.03, (y0 + y1) / 2), H(0.05, (y1 - y0) / 2 + 0.08, depth), QID, side[1], 1);
    put(m, P(c, y1 + 0.04), H(hw + 0.1, 0.055, depth + 0.01), QID, side[2], axis === 'x' ? 0 : 2);
    if (sill) {
      const b = at(P(c, y0 - 0.15), 0.1);
      put(m, P(c, y0 - 0.025), H(hw + 0.13, 0.035, depth + 0.06), QID, b, axis === 'x' ? 0 : 2);
    }
    if (mullion) {
      const g = map.pieces
        .filter(x => x.mat === 'glass' && Math.hypot(...sub(x.p, P(c, (y0 + y1) / 2))) < 1)
        .map(x => x.id);
      put(m, P(c, (y0 + y1) / 2), H(0.018, (y1 - y0) / 2, 0.028), QID, g, 1);
      put(m, P(c, (y0 + y1) / 2 + 0.1), H(hw, 0.016, 0.026), QID, g, axis === 'x' ? 0 : 2);
    }
  };
  {
    const { x, z, w, l, floor } = HOUSE,
      X0 = x - w / 2,
      X1 = x + w / 2,
      Z0 = z - l / 2,
      Z1 = z + l / 2;
    for (const [c, pl] of [
      [x + 2.4, Z1],
      [x - 2.6, Z0],
    ])
      frame('x', c, pl, 0.9, 2.15, 0.55, 0.16, 'siding', true, true);
    for (const [c, pl] of [
      [z - 2, X0],
      [z + 2, X0],
      [z + 1.5, X1],
    ])
      frame('z', c, pl, 0.9, 2.15, 0.55, 0.16, 'siding', true, true);
    for (const pl of [Z0, Z1])
      for (const c of [x - 2.6, x + 2.6])
        frame('x', c, pl, floor + 0.9, floor + 2.15, 0.55, 0.11, 'siding', true, true);
    frame('z', z, X1, floor + 0.9, floor + 2.15, 0.55, 0.11, 'siding', true, true);
    frame('x', x - 2.4, Z1, 0, 2.25, 0.65, 0.15, 'siding', false, false);
    frame('x', x + 2.6, Z0, 0, 2.25, 0.65, 0.15, 'siding', false, false);
    frame('z', z, X0, floor, floor + 2.2, 0.7, 0.1, 'siding', false, false);
    // Gutters, fascia, corner boards, ridge cap, chimney, step.
    for (const s of [-1, 1]) {
      const zz = z + s * (l / 2 + 0.4),
        roof = at([x, HOUSE.eave - 0.25 + 0.0, zz], 0.3);
      put('siding', [x, HOUSE.eave - 0.16, z + s * (l / 2 + 0.36)], [w / 2 + 0.42, 0.09, 0.014], QID, roof, 0);
    }
    for (const px of [X0, X1])
      for (const pz of [Z0, Z1])
        put(
          'siding',
          [px, (floor + HOUSE.eave) / 2, pz],
          [0.09, (HOUSE.eave - floor) / 2, 0.09],
          QID,
          at([px, 4.4, pz], 0.2),
          1,
        );
    for (let i = 0; i < 8; i++) {
      const cx = x - w / 2 - 0.45 + ((i + 0.5) * (w + 0.9)) / 8;
      put(
        'shingle',
        [cx, HOUSE.ridge + 0.12, z],
        [(w + 0.9) / 16 - 0.004, 0.02, 0.13],
        QID,
        at([cx, HOUSE.ridge, z + 0.15], 0.2),
        0,
      );
    }
    const ch: V3 = [x - 3.6, 0, z - 1.4],
      chp = at([x - 3.6, HOUSE.ridge - 0.9, z - 1.4], 0.4);
    put('brick', [ch[0], HOUSE.ridge + 0.05, ch[2]], [0.36, 0.9, 0.36], QID, chp);
    put('concrete', [ch[0], HOUSE.ridge + 1, ch[2]], [0.43, 0.06, 0.43], QID, chp);
    put('beam', [ch[0], HOUSE.ridge + 1.07, ch[2]], [0.18, 0.03, 0.18], QID, chp);
    put('concrete', [x - 2.4, 0.035, Z1 + 0.5], [0.9, 0.035, 0.42]);
    put('concrete', [x + 2.6, 0.035, Z0 - 0.5], [0.9, 0.035, 0.42]);
    for (let i = 0; i < 6; i++) put('concrete', [x, 0.06, i % 2 ? Z1 + 0.02 : Z0 - 0.02], [0.001, 0.001, 0.001]);
    // plinth
    for (const [a, b, hx, hz] of [
      [X0 - 0.1, z, 0.05, l / 2 + 0.12],
      [X1 + 0.1, z, 0.05, l / 2 + 0.12],
    ])
      put('concrete', [a, 0.12, b], [hx, 0.12, hz]);
  }
  {
    const { x, z, w, l, eave, ridge } = BARN;
    const bf = (axis: 'x' | 'z', c: number, pl: number, y0: number, y1: number, hw: number) =>
      frame(axis, c, pl, y0, y1, hw, 0.07, 'fence', y0 > 0.5, false);
    for (const s of [-1, 1]) {
      bf('x', x, z + (s * l) / 2, 0, 3.6, 2.2);
      bf('x', x, z + (s * l) / 2, 4.9, 6.7, 0.9);
      // sliding doors parked open on their rail
      const zz = z + s * (l / 2 + 0.12),
        rail = at([x, 4, z + (s * l) / 2], 0.2);
      put('metalroof', [x, 3.78, zz], [5.2, 0.035, 0.03], QID, rail, 0);
      for (const t of [-1, 1]) {
        const cx = x + t * 3.55,
          par = at([cx, 2, z + (s * l) / 2], 0.15);
        for (let i = 0; i < 10; i++)
          put('barnboard', [cx - 1.1 + (i + 0.5) * 0.22, 1.88, zz + s * 0.03], [0.106, 1.78, 0.014], QID, par, 1, [
            i * 0.2 + 40,
            R() * 2,
            0,
          ]);
        for (const y of [0.35, 1.9, 3.4]) put('siding', [cx, y, zz + s * 0.06], [1.1, 0.075, 0.014], QID, par, 0);
        for (const u of [-1.02, 1.02]) put('siding', [cx + u, 1.88, zz + s * 0.062], [0.075, 1.78, 0.014], QID, par, 1);
        const L = Math.hypot(2.04, 1.5),
          a = Math.atan2(1.5, 2.04) * t;
        for (const cy of [1.12, 2.65])
          put(
            'siding',
            [cx, cy, zz + s * 0.058],
            [L / 2 - 0.05, 0.07, 0.012],
            qAxis([0, 0, 1], cy < 2 ? a : -a),
            par,
            0,
          );
      }
    }
    for (const c of [z - 4.3, z + 4.3]) bf('z', c, x - w / 2, 1.3, 2.4, 0.7);
    for (const c of [z - 5.9, z + 5.9]) bf('z', c, x + w / 2, 1.3, 2.4, 0.7);
    bf('z', z, x + w / 2, 0, 2.4, 0.8);
    for (let i = 0; i < 12; i++) {
      const cz = z - l / 2 - 0.5 + ((i + 0.5) * (l + 1)) / 12;
      put('metalroof', [x, ridge + 0.13, cz], [0.2, 0.02, (l + 1) / 24], QID, at([x + 0.1, ridge, cz], 0.25), 2);
    }
    // knee braces and rafters
    for (const px of [x - 2.6, x + 2.6])
      for (let i = 1; i <= 4; i++)
        for (const s of [-1, 1]) {
          const pz = z - l / 2 + (l * i) / 5;
          put(
            'beam',
            [px + s * 0.5, eave - 0.72, pz],
            [0.62, 0.06, 0.05],
            qAxis([0, 0, 1], s * -0.785),
            at([px, 2, pz]),
            0,
          );
        }
    const ang = Math.atan2(ridge - eave, w / 2),
      sl = Math.hypot(ridge - eave, w / 2);
    for (let i = 0; i <= 14; i++)
      for (const s of [-1, 1]) {
        const pz = z - l / 2 + 0.15 + (i * (l - 0.3)) / 14,
          c: V3 = [x + (s * w) / 4, (eave + ridge) / 2 - 0.1, pz];
        put('beam', c, [sl / 2, 0.08, 0.035], qAxis([0, 0, 1], -s * ang), at([c[0], c[1] + 0.16, pz], 0.15), 0);
      }
  }
  {
    const { x, z, r, h } = SILO; // steel bands
    for (let k = 0; k < 9; k++)
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2,
          y = 0.5 + (k * (h - 0.8)) / 8;
        put(
          'metalroof',
          [x + Math.sin(a) * (r + 0.135), y, z + Math.cos(a) * (r + 0.135)],
          [Math.tan(Math.PI / 16) * (r + 0.14) + 0.004, 0.034, 0.016],
          qAxis([0, 1, 0], a),
          at([x + Math.sin(a) * r, y, z + Math.cos(a) * r], 0.02),
          0,
        );
      }
    for (let i = 0; i < 16; i++)
      if (![0, 1, 2, 15].includes(i))
        for (const u of [-0.5, 0.5]) {
          const a = ((i + u) / 16) * Math.PI * 2;
          put(
            'fence',
            [x + Math.sin(a) * 2.95, h + 0.55, z + Math.cos(a) * 2.95],
            [0.03, 0.46, 0.03],
            qAxis([0, 1, 0], a),
            at([x + Math.sin((i / 16) * 6.283) * 2.95, h + 0.55, z + Math.cos((i / 16) * 6.283) * 2.95], 0.1),
            1,
          );
        }
  }
  {
    const { x, z, l, h } = SHED;
    put('beam', [x, h - 0.1, z - l / 2 + 0.1], [4.4, 0.09, 0.05]);
    put('beam', [x, h - 0.1, z + l / 2 - 0.1], [4.4, 0.09, 0.05]);
  }
  for (const c of map.climbs) {
    // timber/steel ladders for the fixed climb volumes
    const silo = c.p[2] < -10,
      H = silo ? SILO.h + 1 : BARN.loft + 0.9,
      m: Mat = silo ? 'metalroof' : 'beam',
      zz = silo ? SILO.z + SILO.r + 0.26 : c.p[2] - 0.35,
      t = silo ? 0.022 : 0.035;
    for (const s of [-1, 1]) put(m, [c.p[0] + s * 0.27, H / 2, zz], [t, H / 2, t], QID, [], 1);
    const n = Math.round(H / 0.3);
    for (let i = 1; i < n; i++) put(m, [c.p[0], i * 0.3, zz], [0.27, 0.016, 0.016], QID, [], 0);
  }
  // ---- zip lines
  const steel = new THREE.MeshStandardMaterial({ color: '#4a4744', metalness: 0.9, roughness: 0.42 });
  const rod = (a: V3, b: V3, r: number) => {
    const d = sub(b, a),
      L = len(d),
      m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, 8, 1), steel);
    m.position.set(...scale(add(a, b), 0.5));
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...norm(d)));
    m.castShadow = true;
    group.add(m);
    return m;
  };
  for (const zp of map.zips) {
    rod(zp.a, zp.b, 0.013);
    for (const e of [zp.a, zp.b]) {
      const w = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.02, 8, 18), steel);
      w.position.set(...e);
      group.add(w);
    }
  }
  {
    const [z0, z1, z2] = map.zips,
      post = (e: V3, foot: number, lean: V3 = [0, 0, 0]) => {
        const H = e[1] - foot;
        put('beam', [e[0] + lean[0], foot + H / 2 + 0.06, e[2] + lean[2]], [0.075, H / 2 + 0.12, 0.075]);
      };
    post(z0.a, SILO.h, [-0.12, 0, -0.1]);
    post(z0.b, HOUSE.floor, [0.12, 0, 0.05]);
    post(z1.b, 0, [0.12, 0, -0.05]);
    put('beam', [z1.b[0] + 0.5, 0.8, z1.b[2]], [0.05, 1.15, 0.05], qAxis([0, 0, 1], 0.6));
    put('beam', [z1.a[0], z1.a[1] + 0.1, z1.a[2] - 0.45], [0.07, 0.07, 0.75]);
    post(z2.b, 0, [-0.12, 0, 0.06]);
    put('beam', [z2.b[0] - 0.6, 0.8, z2.b[2] + 0.06], [0.05, 1.15, 0.05], qAxis([0, 0, 1], -0.6));
    put('beam', [z2.a[0], z2.a[1] + 0.14, z2.a[2] - 0.35], [0.08, 0.08, 0.5]);
  }
  // A stake marks where something is buried, just outside the heap of earth around a hole.
  for (const s of map.stashes)
    if (!s.kinds.includes('potato')) {
      put('beam', [s.x + 1.9, 0.5, s.z - 0.9], [0.035, 0.62, 0.035], qAxis([0, 0, 1], 0.09));
      put('beam', [s.x + 1.86, 0.92, s.z - 0.86], [0.2, 0.05, 0.014], qAxis([0, 0, 1], 0.2));
    }
  const decor = createDecor(assets);
  dressHouse(map, put, frame, decor);
  {
    const loft = map.pieces.filter(p => p.mat === 'floor' && p.group === 'barn' && p.q === QID);
    for (const o of loft) {
      const n = R() < 0.35 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const a = R() * 6.283;
        decor.quad(
          'straw',
          [o.p[0] + (R() - 0.5) * 0.7, o.p[1] + o.h[1] + 0.003 + i * 0.002, o.p[2] + (R() - 0.5) * 0.3],
          [0, 1, 0],
          [Math.cos(a), 0, Math.sin(a)],
          1.9 + R() * 0.5,
          1.4 + R() * 0.3,
          [o.id],
        );
      }
    }
  }
  group.add(...decor.build());
  for (const b of batches.values()) b.touch();
  const dirty = new Set<BoxBatch>();
  return {
    group,
    looks,
    kill(id) {
      decor.kill(id);
      for (const { b, i } of refs[id]) {
        b.half[i * 4] = b.half[i * 4 + 1] = b.half[i * 4 + 2] = 0;
        b.attrs[2].addUpdateRange(i * 4, 4);
        dirty.add(b);
      }
    },
    restore(dead) {
      decor.restore(dead);
      for (let id = 0; id < refs.length; id++)
        for (const { b, i, h } of refs[id]) {
          b.half.set(h, i * 4);
          dirty.add(b);
        }
      for (const b of dirty) b.attrs[2].clearUpdateRanges();
      for (const id of dead) for (const { b, i } of refs[id]) b.half[i * 4] = b.half[i * 4 + 1] = b.half[i * 4 + 2] = 0;
    },
    flush() {
      for (const b of dirty) b.attrs[2].needsUpdate = true;
      dirty.clear();
    },
  };
}
