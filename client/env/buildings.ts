import * as THREE from 'three';
import type { Assets } from '../api.ts';
import { type GameMap, type Mat, BARN, HOUSE, SHED, SILO } from '../../shared/map.ts';
import { type Quat, type V3, QID, qAxis, qMul, qRot, add, rng, sub, len, norm, scale } from '../../shared/math.ts';
import { BoxBatch, grainOf, makeLooks, uvOffset } from './boxes.ts';

export interface Buildings { group: THREE.Group; kill(id: number): void; restore(dead: Set<number>): void; looks: Record<Mat, THREE.MeshStandardMaterial>; flush(): void }
interface Ref { b: BoxBatch; i: number; h: V3 }
export function createBuildings(map: GameMap, assets: Assets): Buildings {
  const looks = makeLooks(assets), group = new THREE.Group(), refs: Ref[][] = map.pieces.map(() => []), R = rng(5), batches = new Map<string, BoxBatch>();
  const caps: Partial<Record<Mat, number>> = {}; for (const p of map.pieces) caps[p.mat] = (caps[p.mat] ?? 0) + 1;
  const batch = (m: Mat) => { let b = batches.get(m); if (!b) { b = new BoxBatch((caps[m] ?? 0) + 1400, looks[m]); if (m === 'glass') b.mesh.castShadow = false; batches.set(m, b); group.add(b.mesh); } return b; };
  /** parents: the detail disappears when ANY of them dies. */
  const put = (m: Mat, p: V3, h: V3, q: Quat = QID, parents: number[] = [], grain?: number, uv?: V3) => { const b = batch(m), g = grain ?? grainOf(m, h, q), i = b.add(p, q, h, g, uv ?? uvOffset(p, q), R()); for (const k of parents) refs[k].push({ b, i, h }); };
  const at = (p: V3, r = 0.12) => map.pieces.filter(x => x.mat !== 'glass' && x.mat !== 'invisible' && (() => { const d = qRot([-x.q[0], -x.q[1], -x.q[2], x.q[3]], sub(p, x.p)); return Math.abs(d[0]) < x.h[0] + r && Math.abs(d[1]) < x.h[1] + r && Math.abs(d[2]) < x.h[2] + r; })()).slice(0, 1).map(x => x.id);

  for (const pc of map.pieces) {
    if (pc.mat === 'invisible' || (pc.mat as string) === 'car') continue;
    let { p, h } = pc; const { q, mat } = pc, uv = uvOffset(p, q);
    if (mat === 'beam' || mat === 'fence') { uv[0] += R() * 3; uv[1] += R() * 3; uv[2] += R() * 3; }
    if (mat === 'concrete') uv[0] += Math.round(Math.atan2(p[0] - SILO.x, p[2] - SILO.z) * 16 / 6.283) * 1.05;
    if (mat === 'fence') { const j = qMul(q, qAxis([h[0] > h[2] ? 0 : 1, 0, h[0] > h[2] ? 1 : 0], (R() - .5) * .025)); put(mat, p, [h[0], h[1] * (0.9 + R() * .2), h[2]], j, [pc.id], undefined, uv); continue; }
    if (mat === 'barnboard') { // two or three individual planks per section, each slightly proud or shy, with thin gaps that let light through
      const alongX = h[0] > h[2], w = alongX ? h[0] : h[2], n = Math.max(1, Math.round(w / 0.115)), t = alongX ? h[2] : h[0];
      for (let i = 0; i < n; i++) { const o = -w + ((i + .5) * 2 * w) / n, d = (R() - .5) * .022, hw = w / n - 0.0035 - R() * R() * 0.006, top = h[1] - (R() < .25 ? R() * .012 : 0); put(mat, [p[0] + (alongX ? o : d), p[1] - (h[1] - top), p[2] + (alongX ? d : o)], alongX ? [hw, top, t * .55] : [t * .55, top, hw], q, [pc.id], 1, [p[0] + (alongX ? o : d) + Math.floor(R() * 8) * .2, p[1] + R() * 3, p[2] + (alongX ? d : o) + Math.floor(R() * 8) * .2]); }
      continue;
    }
    if (mat === 'siding') { // overlapping clapboards
      const alongX = h[0] > h[2], n = Math.max(1, Math.round(h[1] / 0.08)), t = alongX ? h[2] : h[0], c = alongX ? HOUSE.z : HOUSE.x, s = Math.sign((alongX ? p[2] : p[0]) - c), out = Math.abs((alongX ? p[2] : p[0]) - c) > 2;
      if (out) { put('plaster', p, alongX ? [h[0], h[1], t - .025] : [t - .025, h[1], h[2]], q, [pc.id]);
        for (let i = 0; i < n; i++) { const y = p[1] - h[1] + ((i + .5) * 2 * h[1]) / n, tilt = qAxis(alongX ? [1, 0, 0] : [0, 0, 1], (alongX ? -1 : 1) * s * .1), off = s * (t - .008); put(mat, alongX ? [p[0], y, p[2] + off] : [p[0] + off, y, p[2]], alongX ? [h[0], h[1] / n + .006, .011] : [.011, h[1] / n + .006, h[2]], tilt, [pc.id], alongX ? 0 : 2, [p[0] + R() * .02, y + Math.floor(R() * 8) * .1875, p[2]]); }
        continue; }
    }
    if (mat === 'stone') { put(mat, p, h, q, [pc.id]); put(mat, [p[0], p[1] + h[1] + .03, p[2]], [h[0] + (h[0] < h[2] ? .05 : 0), .05, h[2] + (h[2] < h[0] ? .05 : 0)], qAxis([0, 1, 0], (R() - .5) * .03), [pc.id], 1, [R() * 3, R() * 3, R() * 3]); continue; }
    put(mat, p, h, q, [pc.id], undefined, uv);
    if (mat === 'metalroof' || (mat === 'iron' && h[1] < .06)) { // standing seams give the sheet a real profile
      const ax = grainOf(mat, h, q), w = ax === 0 ? h[2] : h[0], n = Math.max(2, Math.round((2 * w) / .3)); for (let i = 0; i < n; i++) { const o = -w + ((i + .5) * 2 * w) / n; put(mat, add(p, qRot(q, ax === 0 ? [0, h[1] + .012, o] : [o, h[1] + .012, 0])), ax === 0 ? [h[0], .016, .02] : [.02, .016, h[2]], q, [pc.id], ax); }
    }
    if (mat === 'iron' && h[1] >= .3) { const ax = h[0] > h[2], w = ax ? h[0] : h[2], n = Math.max(2, Math.round((2 * w) / .15)); if (pc.group === 'shed') for (let i = 0; i < n; i++) { const o = -w + ((i + .5) * 2 * w) / n; put(mat, add(p, ax ? [o, 0, 0] : [0, 0, o]), ax ? [.028, h[1], h[2] + .014] : [h[0] + .014, h[1], .028], q, [pc.id], 1); } }
    if (mat === 'shingle') { const n = Math.round((2 * h[2]) / .2); for (let i = 0; i < n; i++) { const o = -h[2] + ((i + .5) * 2 * h[2]) / n, tilt = qMul(q, qAxis([1, 0, 0], Math.sign(q[0]) * .055)); put(mat, add(p, qRot(q, [0, h[1] + .012, o])), [h[0], .009, h[2] / n + .02], tilt, [pc.id], 2, add(uvOffset(p, q), [0, 0, o])); } }
  }
  // ---- openings: frames, sills, doors left ajar
  const frame = (axis: 'x' | 'z', c: number, plane: number, y0: number, y1: number, hw: number, depth: number, m: Mat, sill: boolean, mullion: boolean) => {
    const P = (u: number, y: number, o = 0): V3 => (axis === 'x' ? [u, y, plane + o] : [plane + o, y, u]), H = (u: number, y: number, d: number): V3 => (axis === 'x' ? [u, y, d] : [d, y, u]);
    const side = [at(P(c - hw - .15, (y0 + y1) / 2), .1), at(P(c + hw + .15, (y0 + y1) / 2), .1), at(P(c, y1 + .15), .1)];
    put(m, P(c - hw - .03, (y0 + y1) / 2), H(.05, (y1 - y0) / 2 + .08, depth), QID, side[0], 1); put(m, P(c + hw + .03, (y0 + y1) / 2), H(.05, (y1 - y0) / 2 + .08, depth), QID, side[1], 1);
    put(m, P(c, y1 + .04), H(hw + .1, .055, depth + .01), QID, side[2], axis === 'x' ? 0 : 2);
    if (sill) { const b = at(P(c, y0 - .15), .1); put(m, P(c, y0 - .025), H(hw + .13, .035, depth + .06), QID, b, axis === 'x' ? 0 : 2); }
    if (mullion) { const g = map.pieces.filter(x => x.mat === 'glass' && Math.hypot(...sub(x.p, P(c, (y0 + y1) / 2))) < 1).map(x => x.id); put(m, P(c, (y0 + y1) / 2), H(.018, (y1 - y0) / 2, .028), QID, g, 1); put(m, P(c, (y0 + y1) / 2 + .1), H(hw, .016, .026), QID, g, axis === 'x' ? 0 : 2); }
  };
  { const { x, z, w, l, floor } = HOUSE, X0 = x - w / 2, X1 = x + w / 2, Z0 = z - l / 2, Z1 = z + l / 2;
    for (const [c, pl] of [[x + 2.4, Z1], [x - 2.6, Z0]]) frame('x', c, pl, .9, 2.15, .55, .16, 'siding', true, true);
    for (const [c, pl] of [[z - 2, X0], [z + 2, X0], [z + 1.5, X1]]) frame('z', c, pl, .9, 2.15, .55, .16, 'siding', true, true);
    for (const pl of [Z0, Z1]) for (const c of [x - 2.6, x + 2.6]) frame('x', c, pl, floor + .9, floor + 2.15, .55, .11, 'siding', true, true);
    frame('z', z, X1, floor + .9, floor + 2.15, .55, .11, 'siding', true, true);
    frame('x', x - 2.4, Z1, 0, 2.25, .65, .15, 'siding', false, false); frame('x', x + 2.6, Z0, 0, 2.25, .65, .15, 'siding', false, false); frame('z', z, X0, floor, floor + 2.2, .7, .1, 'siding', false, false);
    // Gutters, fascia, corner boards, ridge cap, chimney, step.
    for (const s of [-1, 1]) { const zz = z + s * (l / 2 + .4), roof = at([x, HOUSE.eave - .25 + .0, zz], .3); put('siding', [x, HOUSE.eave - .16, z + s * (l / 2 + .36)], [w / 2 + .42, .09, .014], QID, roof, 0); }
    for (const px of [X0, X1]) for (const pz of [Z0, Z1]) put('siding', [px, (floor + HOUSE.eave) / 2, pz], [.09, (HOUSE.eave - floor) / 2, .09], QID, at([px, 4.4, pz], .2), 1);
    for (let i = 0; i < 8; i++) { const cx = x - w / 2 - .45 + (i + .5) * (w + .9) / 8; put('shingle', [cx, HOUSE.ridge + .12, z], [(w + .9) / 16 - .004, .02, .13], QID, at([cx, HOUSE.ridge, z + .15], .2), 0); }
    const ch: V3 = [x - 3.6, 0, z - 1.4], chp = at([x - 3.6, HOUSE.ridge - .9, z - 1.4], .4); put('brick', [ch[0], HOUSE.ridge - .2, ch[2]], [.36, 1.15, .36], QID, chp); put('concrete', [ch[0], HOUSE.ridge + 1, ch[2]], [.43, .06, .43], QID, chp); put('beam', [ch[0], HOUSE.ridge + 1.07, ch[2]], [.18, .03, .18], QID, chp);
    put('concrete', [x - 2.4, .035, Z1 + .5], [.9, .035, .42]); put('concrete', [x + 2.6, .035, Z0 - .5], [.9, .035, .42]);
    for (let i = 0; i < 6; i++) put('concrete', [x, .06, i % 2 ? Z1 + .02 : Z0 - .02], [.001, .001, .001]);
    // plinth
    for (const [a, b, hx, hz] of [[X0 - .1, z, .05, l / 2 + .12], [X1 + .1, z, .05, l / 2 + .12]]) put('concrete', [a, .12, b], [hx, .12, hz]);
  }
  { const { x, z, w, l, eave, ridge } = BARN;
    const bf = (axis: 'x' | 'z', c: number, pl: number, y0: number, y1: number, hw: number) => frame(axis, c, pl, y0, y1, hw, .07, 'fence', y0 > .5, false);
    for (const s of [-1, 1]) { bf('x', x, z + s * l / 2, 0, 3.6, 2.2); bf('x', x, z + s * l / 2, 4.9, 6.7, .9);
      // sliding doors parked open on their rail
      const zz = z + s * (l / 2 + .12), rail = at([x, 4, z + s * l / 2], .2); put('metalroof', [x, 3.78, zz], [5.2, .035, .03], QID, rail, 0);
      for (const t of [-1, 1]) { const cx = x + t * 3.55, par = at([cx, 2, z + s * l / 2], .15); for (let i = 0; i < 10; i++) put('barnboard', [cx - 1.1 + (i + .5) * .22, 1.88, zz + s * .03], [.106, 1.78, .014], QID, par, 1, [i * .2 + 40, R() * 2, 0]);
        for (const y of [.35, 1.9, 3.4]) put('siding', [cx, y, zz + s * .06], [1.1, .075, .014], QID, par, 0); for (const u of [-1.02, 1.02]) put('siding', [cx + u, 1.88, zz + s * .062], [.075, 1.78, .014], QID, par, 1);
        const L = Math.hypot(2.04, 1.5), a = Math.atan2(1.5, 2.04) * t; for (const cy of [1.12, 2.65]) put('siding', [cx, cy, zz + s * .058], [L / 2 - .05, .07, .012], qAxis([0, 0, 1], cy < 2 ? a : -a), par, 0); }
    }
    for (const c of [z - 4.3, z + 4.3]) bf('z', c, x - w / 2, 1.3, 2.4, .7); for (const c of [z - 5.9, z + 5.9]) bf('z', c, x + w / 2, 1.3, 2.4, .7); bf('z', z, x + w / 2, 0, 2.4, .8);
    for (let i = 0; i < 12; i++) { const cz = z - l / 2 - .5 + (i + .5) * (l + 1) / 12; put('metalroof', [x, ridge + .13, cz], [.2, .02, (l + 1) / 24], QID, at([x + .1, ridge, cz], .25), 2); }
    // knee braces and rafters
    for (const px of [x - 2.6, x + 2.6]) for (let i = 1; i <= 4; i++) for (const s of [-1, 1]) { const pz = z - l / 2 + l * i / 5; put('beam', [px + s * .5, eave - .72, pz], [.62, .06, .05], qAxis([0, 0, 1], s * -.785), at([px, 2, pz]), 0); }
    const ang = Math.atan2(ridge - eave, w / 2), sl = Math.hypot(ridge - eave, w / 2); for (let i = 0; i <= 14; i++) for (const s of [-1, 1]) { const pz = z - l / 2 + .15 + i * (l - .3) / 14, c: V3 = [x + s * w / 4, (eave + ridge) / 2 - .1, pz]; put('beam', c, [sl / 2, .08, .035], qAxis([0, 0, 1], -s * ang), at([c[0], c[1] + .16, pz], .15), 0); }
  }
  { const { x, z, r, h } = SILO; // steel bands
    for (let k = 0; k < 9; k++) for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, y = .5 + k * (h - .8) / 8; put('metalroof', [x + Math.sin(a) * (r + .135), y, z + Math.cos(a) * (r + .135)], [Math.tan(Math.PI / 16) * (r + .14) + .004, .03, .012], qAxis([0, 1, 0], a), at([x + Math.sin(a) * r, y, z + Math.cos(a) * r], .02), 0); }
    for (let i = 0; i < 16; i++) if (![0, 1, 2, 15].includes(i)) for (const u of [-.5, .5]) { const a = ((i + u) / 16) * Math.PI * 2; put('fence', [x + Math.sin(a) * 2.95, h + .55, z + Math.cos(a) * 2.95], [.03, .46, .03], qAxis([0, 1, 0], a), at([x + Math.sin((i / 16) * 6.283) * 2.95, h + .55, z + Math.cos((i / 16) * 6.283) * 2.95], .1), 1); }
  }
  { const { x, z, l, h } = SHED; put('beam', [x, h - .1, z - l / 2 + .1], [4.4, .09, .05]); put('beam', [x, h - .1, z + l / 2 - .1], [4.4, .09, .05]); }
  for (const c of map.climbs) { // timber/steel ladders for the fixed climb volumes
    const silo = c.p[2] < -10, H = silo ? SILO.h + 1 : BARN.loft + .9, m: Mat = silo ? 'metalroof' : 'beam', zz = silo ? SILO.z + SILO.r + .26 : c.p[2] - .35, t = silo ? .022 : .035; for (const s of [-1, 1]) put(m, [c.p[0] + s * .27, H / 2, zz], [t, H / 2, t], QID, [], 1); const n = Math.round(H / .3); for (let i = 1; i < n; i++) put(m, [c.p[0], i * .3, zz], [.27, .016, .016], QID, [], 0);
  }
  // ---- zip lines
  const steel = new THREE.MeshStandardMaterial({ color: '#4a4744', metalness: .9, roughness: .42 });
  const rod = (a: V3, b: V3, r: number) => { const d = sub(b, a), L = len(d), m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, L, 8, 1), steel); m.position.set(...scale(add(a, b), .5)); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...norm(d))); m.castShadow = true; group.add(m); return m; };
  for (const zp of map.zips) { rod(zp.a, zp.b, .013); for (const e of [zp.a, zp.b]) { const w = new THREE.Mesh(new THREE.TorusGeometry(.075, .02, 8, 18), steel); w.position.set(...e); group.add(w); } }
  { const [z0, z1] = map.zips, post = (e: V3, foot: number, lean: V3 = [0, 0, 0]) => { const H = e[1] - foot; put('beam', [e[0] + lean[0], foot + H / 2 + .06, e[2] + lean[2]], [.075, H / 2 + .12, .075]); };
    post(z0.a, SILO.h, [-.12, 0, -.1]); post(z0.b, HOUSE.floor, [.12, 0, .05]); post(z1.b, 0, [.12, 0, -.05]); put('beam', [z1.b[0] + .5, .8, z1.b[2]], [.05, 1.15, .05], qAxis([0, 0, 1], .6)); put('beam', [z1.a[0], z1.a[1] + .1, z1.a[2] - .45], [.07, .07, .75]); }
  for (const b of batches.values()) b.touch();
  const dirty = new Set<BoxBatch>();
  return {
    group, looks,
    kill(id) { for (const { b, i } of refs[id]) { b.half[i * 4] = b.half[i * 4 + 1] = b.half[i * 4 + 2] = 0; b.attrs[2].addUpdateRange(i * 4, 4); dirty.add(b); } },
    restore(dead) { for (let id = 0; id < refs.length; id++) for (const { b, i, h } of refs[id]) { b.half.set(h, i * 4); dirty.add(b); } for (const b of dirty) b.attrs[2].clearUpdateRanges(); for (const id of dead) for (const { b, i } of refs[id]) b.half[i * 4] = b.half[i * 4 + 1] = b.half[i * 4 + 2] = 0; },
    flush() { for (const b of dirty) b.attrs[2].needsUpdate = true; dirty.clear(); },
  };
}
