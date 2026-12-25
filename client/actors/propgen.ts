/** Builds the render model for every PropKind, fitted exactly to its collision box. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Assets, PbrSet } from '../api.ts';
import { PROPS, type PropKind } from '../../shared/props.ts';
import { rng } from '../../shared/math.ts';

const SCANS: Partial<Record<PropKind, [string, [number, number, number]]>> = { // model, rotation
  crate: ['wooden_crate_02', [0, Math.PI / 2, 0]], crate_small: ['wooden_crate_01', [0, 0, 0]], military: ['old_military_crate', [0, 0, 0]], barrel: ['barrel_03', [0, 0, 0]], barrel_red: ['Barrel_01', [0, 0, 0]],
  wine_barrel: ['wine_barrel_01', [0, 0, 0]], propane: ['propane_tank', [0, 0, 0]], jerrycan: ['metal_jerrycan', [0, 0, 0]], ladder: ['ladder_sectioned_01', [0, 0, 0]], stepladder: ['wooden_ladder', [0, Math.PI / 2, 0]],
  tyre: ['old_tyre', [Math.PI / 2, 0, 0]], bucket: ['wooden_bucket_01', [0, 0, 0]], milk_crate: ['plastic_crate_02', [0, 0, 0]], cardboard: ['cardboard_box_01', [0, Math.PI / 2, 0]], chair: ['WoodenChair_01', [0, 0, 0]], grenade: ['stick_grenade', [0, 0, 0]],
};
export const pbr = (s: PbrSet, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ map: s.map, normalMap: s.normalMap, roughnessMap: s.arm, metalnessMap: s.arm, aoMap: s.arm, roughness: 1, metalness: 1, ...o });
export function paint(g: THREE.BufferGeometry, c: THREE.ColorRepresentation): THREE.BufferGeometry {
  const k = new THREE.Color(c), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set([k.r, k.g, k.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
export const flat = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map(g => (g.index ? g.toNonIndexed() : g)))!;
/** World-scale box projection so any procedural shape can use a tiling scan. */
export function boxUV(g0: THREE.BufferGeometry, scale: number, ox = 0, oy = 0, swap = false): THREE.BufferGeometry {
  const g = g0.index ? g0.toNonIndexed() : g0, p = g.attributes.position, uv = new Float32Array(p.count * 2), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1).sub(a); c.fromBufferAttribute(p, i + 2).sub(a); b.cross(c); const x = Math.abs(b.x), y = Math.abs(b.y), z = Math.abs(b.z);
    for (let k = 0; k < 3; k++) { const X = p.getX(i + k), Y = p.getY(i + k), Z = p.getZ(i + k); let u = z >= x && z >= y ? X : x >= y ? Z : X, v = z >= x && z >= y ? Y : x >= y ? Y : Z; if (swap) [u, v] = [v, u]; uv[(i + k) * 2] = u * scale + ox; uv[(i + k) * 2 + 1] = v * scale + oy; }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g;
}
export function buildProp(kind: PropKind, A: Assets): THREE.Group {
  const h = PROPS[kind].h, out = new THREE.Group(); out.name = kind; let inner: THREE.Object3D;
  const s = SCANS[kind];
  if (s) { inner = new THREE.Group(); const m = A.model(s[0]); m.rotation.set(...s[1]); inner.add(m); }
  else if (kind === 'hay') inner = hay(A, h); else if (kind === 'plank') inner = plank(A, h); else inner = bomb(h);
  inner.updateMatrixWorld(true); const box = new THREE.Box3().setFromObject(inner, true), sz = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const fit = new THREE.Group(); inner.position.sub(c); fit.add(inner); fit.scale.set((2 * h[0]) / sz.x, (2 * h[1]) / sz.y, (2 * h[2]) / sz.z);
  // bake into plain meshes so a prop is one object per material
  fit.updateMatrixWorld(true);
  fit.traverse(o => { const m = o as THREE.Mesh; if (!m.isMesh) return; const g = bake(m.geometry, m.matrixWorld), r = new THREE.Mesh(g, m.material); r.name = m.name; r.castShadow = r.receiveShadow = true; out.add(r); });
  return out;
}
/** Applies a matrix to (possibly quantised) geometry as floats. */
export function bake(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const r = new THREE.BufferGeometry(); if (g.index) r.setIndex(g.index);
  for (const [k, a] of Object.entries(g.attributes)) { const n = a.itemSize, f = new Float32Array(a.count * n); for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) f[i * n + c] = a.getComponent(i, c); r.setAttribute(k, new THREE.BufferAttribute(f, n)); }
  r.applyMatrix4(m); r.computeBoundingSphere(); r.computeBoundingBox(); return r;
}
function hay(A: Assets, h: readonly number[]) {
  const R = rng(11), g = new RoundedBoxGeometry(h[0] * 2 - .05, h[1] * 2 - .05, h[2] * 2 - .05, 6, .07), p = g.attributes.position;
  const bump = (x: number, y: number, z: number) => Math.sin(x * 17 + z * 5) * .5 + Math.sin(y * 23 + x * 9) * .3 + Math.sin(z * 19 - y * 11) * .4;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), twine = Math.min(Math.abs(x - .27), Math.abs(x + .27)), k = 1 + bump(x, y, z) * .014 - .035 * Math.exp(-(twine * twine) / .0012);
    p.setXYZ(i, x * (1 + bump(z, x, y) * .008), y * k, z * k);
  }
  g.computeVertexNormals(); const parts = [paint(boxUV(g, 1.15), '#ffe9bd')];
  for (let i = 0; i < 260; i++) { // loose straws break up the silhouette
    const f = Math.floor(R() * 6), L = .05 + R() * .11, w = .0025 + R() * .003, s = new THREE.PlaneGeometry(w, L), a = [R() * 2 - 1, R() * 2 - 1, R() * 2 - 1], ax = f >> 1, sg = f & 1 ? 1 : -1; a[ax] = sg;
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(R() - .5, R() - .5, R() - .5).multiplyScalar(2.2).setComponent(ax, sg * (.25 + R() * .4)).normalize());
    s.translate(0, L * .4, 0); s.applyQuaternion(q); s.translate(a[0] * (h[0] - .035), a[1] * (h[1] - .035), a[2] * (h[2] - .035)); const uv = s.attributes.uv, u0 = R(), v0 = R(); for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) * .01, v0 + uv.getY(k) * .1); parts.push(paint(s, R() > .5 ? '#fff0c4' : '#d9b777'));
  }
  for (const x of [-.27, .27]) { const c = new THREE.CatmullRomCurve3([[1, 1], [1, -1], [-1, -1], [-1, 1]].flatMap(([a, b], i, l) => { const n = l[(i + 1) % 4], Y = h[1] - .045, Z = h[2] - .045; return [.12, .5, .88].map(t => new THREE.Vector3(x + (t === .5 ? .006 : 0), (a + (n[0] - a) * t) * Y, (b + (n[1] - b) * t) * Z)); }), true, 'catmullrom', .2); parts.push(paint(new THREE.TubeGeometry(c, 48, .0045, 5, true), '#4b5a2c')); }
  return new THREE.Mesh(flat(parts), pbr(A.tex('reed_roof_04'), { vertexColors: true, side: THREE.DoubleSide, metalness: 0 }));
}
function plank(A: Assets, h: readonly number[]) {
  const R = rng(3), g = new RoundedBoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2, 2, .006), p = g.attributes.position; void R;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (Math.abs(y) > h[1] - .02) { const x = p.getX(i); p.setY(i, y - Math.sign(y) * (Math.abs(Math.sin(x * 41 + (y > 0 ? 1 : 4))) * .05 + Math.abs(Math.sin(x * 97)) * .03)); } }
  g.computeVertexNormals(); const u = boxUV(g, .8, .315, .1); return new THREE.Mesh(u, pbr(A.tex('weathered_planks'), { metalness: 0, color: '#d8c8b4' }));
}
function bomb(h: readonly number[]) {
  const P: THREE.BufferGeometry[] = [], L = h[0] * 1.75, r = .052; const cyl = (rad: number, len: number, y: number, z: number, x: number, c: string, seg = 20) => { const g = new THREE.CylinderGeometry(rad, rad, len, seg, 1); g.rotateZ(Math.PI / 2); g.translate(x, y, z); P.push(paint(g, c)); };
  for (const [y, z] of [[-.075, -.105], [-.075, 0], [-.075, .105], [.016, -.053], [.016, .053]]) { cyl(r, L, y, z, 0, '#7d2a1c'); cyl(r * 1.02, .03, y, z, -L / 2 + .02, '#b7a37c'); cyl(r * 1.02, .03, y, z, L / 2 - .02, '#b7a37c'); cyl(.006, .03, y, z, L / 2 + .012, '#1c1a18', 6); }
  for (const x of [-.11, .11]) { const s = new THREE.Shape(); s.absarc(-.105, -.075, r + .004, Math.PI / 2 + .7, Math.PI * 1.5); s.absarc(.105, -.075, r + .004, -Math.PI / 2, .55); s.absarc(.053, .016, r + .004, .55, Math.PI / 2); s.absarc(-.053, .016, r + .004, Math.PI / 2, Math.PI / 2 + .9); const g = new THREE.ExtrudeGeometry(s, { depth: .045, bevelEnabled: false, curveSegments: 14 }); g.rotateY(Math.PI / 2); g.translate(x - .022, 0, 0); g.scale(1, 1, -1); P.push(paint(flip(g), '#22221f')); }
  const b = new RoundedBoxGeometry(.17, .05, .12, 3, .008); b.translate(0, .092, 0); P.push(paint(b, '#34382f')); const bz = new RoundedBoxGeometry(.1, .012, .05, 2, .004); bz.translate(-.015, .119, .01); P.push(paint(bz, '#0c0d0c'));
  const wire = (pts: number[][], c: string) => P.push(paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(q => new THREE.Vector3(...(q as [number, number, number])))), 22, .0038, 6), c));
  wire([[.08, .1, .02], [.13, .13, .03], [.18, .06, .055], [.2, .016, .053]], '#a51b14'); wire([[.08, .095, -.03], [.14, .11, -.05], [.19, .05, -.06], [.2, .016, -.053]], '#c9a227'); wire([[-.08, .1, .03], [-.13, .14, .06], [-.17, .03, .13], [.0, -.03, .152], [.2, -.075, .105]], '#2b5fa8');
  const g = new THREE.Group(), geos = P.map(q => { const n = q.index ? q.toNonIndexed() : q; n.deleteAttribute('uv'); return n; });
  g.add(new THREE.Mesh(mergeGeometries(geos)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .62, metalness: .05 })));
  const c = document.createElement('canvas'); c.width = 128; c.height = 64; const x = c.getContext('2d')!; x.fillStyle = '#100'; x.fillRect(0, 0, 128, 64); x.fillStyle = '#ff2a12'; x.font = 'bold 44px Menlo,monospace'; x.textAlign = 'center'; x.fillText('0:05', 64, 47);
  const face = new THREE.PlaneGeometry(.085, .036); face.rotateX(-Math.PI / 2); face.translate(-.015, .1262, .01); const led = new THREE.SphereGeometry(.008, 10, 8); led.translate(.062, .119, .03); const lu = led.attributes.uv; for (let i = 0; i < lu.count; i++) lu.setXY(i, .5, .55);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; const e = new THREE.Mesh(flat([face, led]), new THREE.MeshStandardMaterial({ color: 0, emissive: '#fff', emissiveMap: t, emissiveIntensity: 3, roughness: .3 })); e.name = 'led'; g.add(e); return g;
}
function flip(g: THREE.BufferGeometry) { const p = g.attributes.position, n = g.attributes.normal; for (let i = 0; i < p.count; i += 3) for (const a of [p, n]) { const v = [a.getX(i), a.getY(i), a.getZ(i)]; a.setXYZ(i, a.getX(i + 1), a.getY(i + 1), a.getZ(i + 1)); a.setXYZ(i + 1, v[0], v[1], v[2]); } return g; }
