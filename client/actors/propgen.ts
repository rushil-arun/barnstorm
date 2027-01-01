/** Builds the render model for every PropKind, fitted exactly to its collision box. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Assets, PbrSet } from '../api.ts';
import { PROPS, type PropKind } from '../../shared/props.ts';
import { rng } from '../../shared/math.ts';

const SCANS: Partial<Record<PropKind, [string, [number, number, number]]>> = {
  // model, rotation
  crate: ['wooden_crate_02', [0, Math.PI / 2, 0]],
  crate_small: ['wooden_crate_01', [0, 0, 0]],
  military: ['old_military_crate', [0, 0, 0]],
  barrel: ['barrel_03', [0, 0, 0]],
  barrel_red: ['Barrel_01', [0, 0, 0]],
  wine_barrel: ['wine_barrel_01', [0, 0, 0]],
  propane: ['propane_tank', [0, 0, 0]],
  jerrycan: ['metal_jerrycan', [0, 0, 0]],
  ladder: ['ladder_sectioned_01', [0, 0, 0]],
  stepladder: ['wooden_ladder', [0, Math.PI / 2, 0]],
  tyre: ['old_tyre', [Math.PI / 2, 0, 0]],
  bucket: ['wooden_bucket_01', [0, 0, 0]],
  milk_crate: ['plastic_crate_02', [0, 0, 0]],
  cardboard: ['cardboard_box_01', [0, Math.PI / 2, 0]],
  grenade: ['stick_grenade', [0, 0, 0]],
};
export const pbr = (s: PbrSet, o: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({
    map: s.map,
    normalMap: s.normalMap,
    roughnessMap: s.arm,
    metalnessMap: s.arm,
    aoMap: s.arm,
    roughness: 1,
    metalness: 1,
    ...o,
  });
export function paint(g: THREE.BufferGeometry, c: THREE.ColorRepresentation): THREE.BufferGeometry {
  const k = new THREE.Color(c),
    n = g.attributes.position.count,
    a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([k.r, k.g, k.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
export const flat = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map(g => (g.index ? g.toNonIndexed() : g)))!;
/** World-scale box projection so any procedural shape can use a tiling scan. */
export function boxUV(g0: THREE.BufferGeometry, scale: number, ox = 0, oy = 0, swap = false): THREE.BufferGeometry {
  const g = g0.index ? g0.toNonIndexed() : g0,
    p = g.attributes.position,
    uv = new Float32Array(p.count * 2),
    a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    c.fromBufferAttribute(p, i + 2).sub(a);
    b.cross(c);
    const x = Math.abs(b.x),
      y = Math.abs(b.y),
      z = Math.abs(b.z);
    for (let k = 0; k < 3; k++) {
      const X = p.getX(i + k),
        Y = p.getY(i + k),
        Z = p.getZ(i + k);
      let u = z >= x && z >= y ? X : x >= y ? Z : X,
        v = z >= x && z >= y ? Y : x >= y ? Y : Z;
      if (swap) [u, v] = [v, u];
      uv[(i + k) * 2] = u * scale + ox;
      uv[(i + k) * 2 + 1] = v * scale + oy;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
export function buildProp(kind: PropKind, A: Assets): THREE.Group {
  const h = PROPS[kind].h,
    out = new THREE.Group();
  out.name = kind;
  let inner: THREE.Object3D;
  const s = SCANS[kind];
  if (s) {
    inner = new THREE.Group();
    const m = A.model(s[0]);
    m.rotation.set(...s[1]);
    inner.add(m);
  } else if (kind === 'hay') inner = hay(A, h);
  else if (kind === 'chair') inner = chair(A);
  else if (kind === 'plank') inner = plank(A, h);
  else if (kind === 'apple') inner = apple();
  else if (kind === 'potato') inner = potato();
  else if (kind === 'milk') inner = milk();
  else if (kind === 'pie') inner = pie();
  else if (kind === 'ammo') inner = ammoTin(h);
  else if (kind === 'shovel') inner = shovel();
  else inner = bomb(h);
  inner.updateMatrixWorld(true);
  // Straws stick out of a hay bale. Fitting them into the box too left the bale smaller than it is solid, so it floated.
  const box =
      kind === 'hay'
        ? new THREE.Box3(new THREE.Vector3(...h).negate(), new THREE.Vector3(...h))
        : new THREE.Box3().setFromObject(inner, true),
    sz = box.getSize(new THREE.Vector3()),
    c = box.getCenter(new THREE.Vector3());
  const fit = new THREE.Group();
  inner.position.sub(c);
  fit.add(inner);
  fit.scale.set((2 * h[0]) / sz.x, (2 * h[1]) / sz.y, (2 * h[2]) / sz.z);
  // bake into plain meshes so a prop is one object per material
  fit.updateMatrixWorld(true);
  fit.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = bake(m.geometry, m.matrixWorld),
      r = new THREE.Mesh(g, m.material);
    r.name = m.name;
    r.receiveShadow = true;
    r.castShadow = !(m.material as THREE.Material).transparent; // clear glass
    out.add(r);
  });
  return out;
}
/** Applies a matrix to (possibly quantised) geometry as floats. */
export function bake(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const r = new THREE.BufferGeometry();
  if (g.index) r.setIndex(g.index);
  for (const [k, a] of Object.entries(g.attributes)) {
    const n = a.itemSize,
      f = new Float32Array(a.count * n);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) f[i * n + c] = a.getComponent(i, c);
    r.setAttribute(k, new THREE.BufferAttribute(f, n));
  }
  r.applyMatrix4(m);
  r.computeBoundingSphere();
  r.computeBoundingBox();
  return r;
}
function hay(A: Assets, h: readonly number[]) {
  const R = rng(11),
    g = new RoundedBoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2, 6, 0.07),
    p = g.attributes.position;
  const bump = (x: number, y: number, z: number) =>
    Math.sin(x * 17 + z * 5) * 0.5 + Math.sin(y * 23 + x * 9) * 0.3 + Math.sin(z * 19 - y * 11) * 0.4;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i),
      twine = Math.min(Math.abs(x - 0.27), Math.abs(x + 0.27)),
      k = 1 + bump(x, y, z) * 0.014 - 0.035 * Math.exp(-(twine * twine) / 0.0012);
    p.setXYZ(i, x * (1 + bump(z, x, y) * 0.008), y * k, z * k);
  }
  g.computeVertexNormals();
  const parts = [paint(boxUV(g, 1.15), '#ffe9bd')];
  for (let i = 0; i < 260; i++) {
    // loose straws break up the silhouette
    const f = Math.floor(R() * 6),
      L = 0.05 + R() * 0.11,
      w = 0.0025 + R() * 0.003,
      s = new THREE.PlaneGeometry(w, L),
      a = [R() * 2 - 1, R() * 2 - 1, R() * 2 - 1],
      ax = f >> 1,
      sg = f & 1 ? 1 : -1;
    a[ax] = sg;
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5)
        .multiplyScalar(2.2)
        .setComponent(ax, sg * (0.25 + R() * 0.4))
        .normalize(),
    );
    s.translate(0, L * 0.4, 0);
    s.applyQuaternion(q);
    s.translate(a[0] * (h[0] - 0.01), a[1] * (h[1] - 0.01), a[2] * (h[2] - 0.01));
    const uv = s.attributes.uv,
      u0 = R(),
      v0 = R();
    for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) * 0.01, v0 + uv.getY(k) * 0.1);
    parts.push(paint(s, R() > 0.5 ? '#fff0c4' : '#d9b777'));
  }
  for (const x of [-0.27, 0.27]) {
    const c = new THREE.CatmullRomCurve3(
      [
        [1, 1],
        [1, -1],
        [-1, -1],
        [-1, 1],
      ].flatMap(([a, b], i, l) => {
        const n = l[(i + 1) % 4],
          Y = h[1] - 0.02,
          Z = h[2] - 0.02;
        return [0.12, 0.5, 0.88].map(
          t => new THREE.Vector3(x + (t === 0.5 ? 0.006 : 0), (a + (n[0] - a) * t) * Y, (b + (n[1] - b) * t) * Z),
        );
      }),
      true,
      'catmullrom',
      0.2,
    );
    parts.push(paint(new THREE.TubeGeometry(c, 48, 0.0045, 5, true), '#4b5a2c'));
  }
  return new THREE.Mesh(
    flat(parts),
    pbr(A.tex('reed_roof_04'), { vertexColors: true, side: THREE.DoubleSide, metalness: 0 }),
  );
}
function plank(A: Assets, h: readonly number[]) {
  const R = rng(3),
    g = new RoundedBoxGeometry(h[0] * 2, h[1] * 2, h[2] * 2, 2, 0.006),
    p = g.attributes.position;
  void R;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (Math.abs(y) > h[1] - 0.02) {
      const x = p.getX(i);
      p.setY(
        i,
        y - Math.sign(y) * (Math.abs(Math.sin(x * 41 + (y > 0 ? 1 : 4))) * 0.05 + Math.abs(Math.sin(x * 97)) * 0.03),
      );
    }
  }
  g.computeVertexNormals();
  const u = boxUV(g, 0.36, 0.315, 0.1);
  return new THREE.Mesh(u, pbr(A.tex('weathered_planks'), { metalness: 0, color: '#d8c8b4' }));
}
function bomb(h: readonly number[]) {
  const P: THREE.BufferGeometry[] = [],
    L = h[0] * 1.75,
    r = 0.052;
  const cyl = (rad: number, len: number, y: number, z: number, x: number, c: string, seg = 20) => {
    const g = new THREE.CylinderGeometry(rad, rad, len, seg, 1);
    g.rotateZ(Math.PI / 2);
    g.translate(x, y, z);
    P.push(paint(g, c));
  };
  for (const [y, z] of [
    [-0.075, -0.105],
    [-0.075, 0],
    [-0.075, 0.105],
    [0.016, -0.053],
    [0.016, 0.053],
  ]) {
    cyl(r, L, y, z, 0, '#7d2a1c');
    cyl(r * 1.02, 0.03, y, z, -L / 2 + 0.02, '#b7a37c');
    cyl(r * 1.02, 0.03, y, z, L / 2 - 0.02, '#b7a37c');
    cyl(0.006, 0.03, y, z, L / 2 + 0.012, '#1c1a18', 6);
  }
  for (const x of [-0.11, 0.11]) {
    const s = new THREE.Shape();
    s.absarc(-0.105, -0.075, r + 0.004, Math.PI / 2 + 0.7, Math.PI * 1.5);
    s.absarc(0.105, -0.075, r + 0.004, -Math.PI / 2, 0.55);
    s.absarc(0.053, 0.016, r + 0.004, 0.55, Math.PI / 2);
    s.absarc(-0.053, 0.016, r + 0.004, Math.PI / 2, Math.PI / 2 + 0.9);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.045, bevelEnabled: false, curveSegments: 14 });
    g.rotateY(Math.PI / 2);
    g.translate(x - 0.022, 0, 0);
    g.scale(1, 1, -1);
    P.push(paint(flip(g), '#22221f'));
  }
  const b = new RoundedBoxGeometry(0.17, 0.05, 0.12, 3, 0.008);
  b.translate(0, 0.092, 0);
  P.push(paint(b, '#34382f'));
  const bz = new RoundedBoxGeometry(0.1, 0.012, 0.05, 2, 0.004);
  bz.translate(-0.015, 0.119, 0.01);
  P.push(paint(bz, '#0c0d0c'));
  const wire = (pts: number[][], c: string) =>
    P.push(
      paint(
        new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3(pts.map(q => new THREE.Vector3(...(q as [number, number, number])))),
          22,
          0.0038,
          6,
        ),
        c,
      ),
    );
  wire(
    [
      [0.08, 0.1, 0.02],
      [0.13, 0.13, 0.03],
      [0.18, 0.06, 0.055],
      [0.2, 0.016, 0.053],
    ],
    '#a51b14',
  );
  wire(
    [
      [0.08, 0.095, -0.03],
      [0.14, 0.11, -0.05],
      [0.19, 0.05, -0.06],
      [0.2, 0.016, -0.053],
    ],
    '#c9a227',
  );
  wire(
    [
      [-0.08, 0.1, 0.03],
      [-0.13, 0.14, 0.06],
      [-0.17, 0.03, 0.13],
      [0.0, -0.03, 0.152],
      [0.2, -0.075, 0.105],
    ],
    '#2b5fa8',
  );
  const g = new THREE.Group(),
    geos = P.map(q => {
      const n = q.index ? q.toNonIndexed() : q;
      n.deleteAttribute('uv');
      return n;
    });
  g.add(
    new THREE.Mesh(
      mergeGeometries(geos)!,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05 }),
    ),
  );
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const x = c.getContext('2d')!;
  x.fillStyle = '#100';
  x.fillRect(0, 0, 128, 64);
  x.fillStyle = '#ff2a12';
  x.font = 'bold 44px Menlo,monospace';
  x.textAlign = 'center';
  x.fillText('0:05', 64, 47);
  const face = new THREE.PlaneGeometry(0.085, 0.036);
  face.rotateX(-Math.PI / 2);
  face.translate(-0.015, 0.1262, 0.01);
  const led = new THREE.SphereGeometry(0.008, 10, 8);
  led.translate(0.062, 0.119, 0.03);
  const lu = led.attributes.uv;
  for (let i = 0; i < lu.count; i++) lu.setXY(i, 0.5, 0.55);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const e = new THREE.Mesh(
    flat([face, led]),
    new THREE.MeshStandardMaterial({
      color: 0,
      emissive: '#fff',
      emissiveMap: t,
      emissiveIntensity: 3,
      roughness: 0.3,
    }),
  );
  e.name = 'led';
  g.add(e);
  return g;
}
function flip(g: THREE.BufferGeometry) {
  const p = g.attributes.position,
    n = g.attributes.normal;
  for (let i = 0; i < p.count; i += 3)
    for (const a of [p, n]) {
      const v = [a.getX(i), a.getY(i), a.getZ(i)];
      a.setXYZ(i, a.getX(i + 1), a.getY(i + 1), a.getZ(i + 1));
      a.setXYZ(i + 1, v[0], v[1], v[2]);
    }
  return g;
}

/** Ladder-back kitchen chair: turned legs, curved slats, dished seat. */
const lathe = (pts: [number, number][], seg = 28) =>
  new THREE.LatheGeometry(
    pts.map(([r, y]) => new THREE.Vector2(r, y)),
    seg,
  );
const painted = (gs: THREE.BufferGeometry[], o: THREE.MeshPhysicalMaterialParameters) =>
  new THREE.Mesh(flat(gs), new THREE.MeshPhysicalMaterial({ vertexColors: true, metalness: 0, ...o }));
/** Colours every vertex by its place. */
function tint(g: THREE.BufferGeometry, at: (x: number, y: number, z: number) => THREE.Color) {
  const p = g.attributes.position,
    c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) at(p.getX(i), p.getY(i), p.getZ(i)).toArray(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}
function potato() {
  const g = new THREE.SphereGeometry(0.05, 28, 20),
    p = g.attributes.position,
    eyes = Array.from({ length: 7 }, (_, i) => new THREE.Vector3(Math.sin(i * 2.4), Math.cos(i * 1.7), Math.cos(i * 2.4)).setLength(0.05)), // prettier-ignore
    v = new THREE.Vector3(),
    near = (x: number, y: number, z: number) => Math.min(...eyes.map(e => e.distanceTo(v.set(x, y, z))));
  const at: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i),
      e = near(x, y, z);
    at.push(e);
    const k = 1 + 0.07 * Math.sin(x * 60 + 1) + 0.05 * Math.sin(y * 70 + z * 40) - 0.09 * Math.exp(-((e / 0.007) ** 2));
    const blunt = 1 + 14 * x * x * (1 + 6 * x); // a potato is round at its ends, and thicker at one
    p.setXYZ(i, x * k * 1.35, y * k * blunt, z * k * blunt);
  }
  g.computeVertexNormals();
  const R = rng(9),
    c = new Float32Array(p.count * 3),
    skin = new THREE.Color('#7d5a35'),
    soil = new THREE.Color('#33210f');
  for (let i = 0; i < p.count; i++)
    skin
      .clone()
      .lerp(
        soil,
        Math.min(
          1,
          0.28 * R() +
            0.3 * Math.max(0, Math.sin(p.getX(i) * 90) * Math.cos(p.getZ(i) * 80)) +
            0.75 * Math.exp(-((at[i] / 0.009) ** 2)),
        ),
      )
      .toArray(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }));
}
function apple() {
  const R = rng(4),
    red = new THREE.Color('#7d0a08'),
    gold = new THREE.Color('#a8661c'),
    skin = lathe(
      [
        [0.0, -0.036],
        [0.012, -0.043],
        [0.024, -0.044],
        [0.038, -0.034],
        [0.047, -0.014],
        [0.05, 0.008],
        [0.045, 0.028],
        [0.032, 0.041],
        [0.018, 0.043],
        [0.007, 0.036],
        [0.0, 0.028],
      ],
      30,
    ),
    streak = Array.from({ length: 31 }, () => R());
  const body = tint(skin, (x, y, z) => {
    const a = ((Math.atan2(z, x) / (2 * Math.PI) + 1) % 1) * 30,
      k = streak[Math.floor(a)] * 0.3 + Math.max(0, Math.abs(y) - 0.03) * 22;
    return red.clone().lerp(gold, Math.min(0.85, k));
  });
  const stem = new THREE.CylinderGeometry(0.0022, 0.0016, 0.026, 7);
  stem.rotateZ(0.25);
  stem.translate(0.002, 0.043, 0);
  const g = new THREE.Group();
  g.add(painted([body, paint(stem, '#4a3016')], { roughness: 0.32, clearcoat: 0.35, clearcoatRoughness: 0.35 }));
  return g;
}
/** A glass bottle: the milk is a solid of its own inside, a finger below the cap. */
function milk() {
  const glass = lathe([
      [0, -0.135],
      [0.048, -0.135],
      [0.055, -0.128],
      [0.055, 0.02],
      [0.05, 0.05],
      [0.029, 0.088],
      [0.025, 0.112],
      [0.028, 0.116],
      [0.028, 0.124],
    ]),
    inside = lathe([
      [0, -0.129],
      [0.05, -0.127],
      [0.051, 0.02],
      [0.046, 0.048],
      [0.026, 0.084],
      [0.023, 0.095],
      [0, 0.095],
    ]),
    cap = lathe([
      [0.0305, 0.114],
      [0.0305, 0.13],
      [0.027, 0.135],
      [0, 0.135],
    ]),
    g = new THREE.Group();
  g.add(
    painted([paint(inside, '#f3ecdc'), paint(cap, '#a8323a')], { roughness: 0.45 }),
    new THREE.Mesh(
      glass,
      new THREE.MeshPhysicalMaterial({
        color: '#dfeef0',
        roughness: 0.06,
        metalness: 0,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      }),
    ),
  );
  return g;
}
/** Apple pie in a tin: a crimped rim and a lattice over dark filling. */
function pie() {
  const R = rng(9),
    crust = (g: THREE.BufferGeometry, k = 0) =>
      tint(g, (x, y, z) =>
        new THREE.Color('#a9651f').lerp(
          new THREE.Color('#5c2c0c'),
          Math.min(1, Math.max(0, k + 0.32 * Math.sin(x * 61 + z * 37) * Math.sin(z * 53 - x * 29) + y * 5)),
        ),
      );
  const filling = new THREE.CircleGeometry(0.135, 40);
  filling.rotateX(-Math.PI / 2);
  filling.translate(0, 0.021, 0);
  const parts = [paint(filling, '#4a1606')];
  const rim = new THREE.TorusGeometry(0.139, 0.012, 10, 96);
  rim.rotateX(Math.PI / 2);
  const p = rim.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i)),
      k = 1 + 0.028 * Math.sin(a * 30);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * (1 + 0.35 * Math.sin(a * 30)) + 0.03, p.getZ(i) * k);
  }
  rim.computeVertexNormals();
  parts.push(crust(rim, 0.25));
  for (const turn of [0, 1])
    for (let i = -2; i <= 2; i++) {
      const at = i * 0.048,
        L = 2 * Math.sqrt(0.134 ** 2 - at ** 2),
        s = new THREE.BoxGeometry(0.023, 0.006, L, 2, 1, 20),
        q = s.attributes.position;
      // over and under the strips that cross it
      for (let k = 0; k < q.count; k++)
        q.setY(k, q.getY(k) + 0.029 + 0.0035 * Math.cos((q.getZ(k) / 0.048) * Math.PI + (i + turn) * Math.PI));
      s.translate(at + (R() - 0.5) * 0.004, 0, 0);
      if (turn) s.rotateY(Math.PI / 2);
      s.computeVertexNormals();
      parts.push(crust(s, 0.12));
    }
  const tin = lathe(
      [
        [0, -0.045],
        [0.11, -0.045],
        [0.115, -0.042],
        [0.148, 0.022],
        [0.158, 0.024],
        [0.16, 0.021],
        [0.15, 0.018],
        [0.118, -0.045],
      ],
      48,
    ),
    g = new THREE.Group();
  g.add(
    painted(parts, { roughness: 0.62 }),
    new THREE.Mesh(
      tin,
      new THREE.MeshStandardMaterial({ color: '#a9abad', metalness: 1, roughness: 0.38, side: THREE.DoubleSide }),
    ),
  );
  return g;
}
/** Olive steel ammunition can with a clamped lid, a folding handle and a yellow stencil band. */
function ammoTin([x, y, z]: readonly number[]) {
  const parts: THREE.BufferGeometry[] = [],
    box = (w: number, h: number, d: number, px: number, py: number, pz: number, c: string, r = 0.004) => {
      const g = new RoundedBoxGeometry(w, h, d, 3, r);
      g.translate(px, py, pz);
      parts.push(paint(g, c));
    };
  const H = y * 2 - 0.02;
  box(x * 2 - 0.02, H - 0.03, z * 2 - 0.02, 0, -0.025, 0, '#4d5632', 0.008);
  box(x * 2 - 0.008, 0.03, z * 2 - 0.008, 0, y - 0.035, 0, '#434b2b', 0.006);
  for (const s of [-1, 1]) {
    box(0.012, H * 0.62, 0.05, s * (x - 0.007), -0.012, 0, '#3a4126');
    for (const k of [-1, 1]) box(x * 1.25, 0.006, 0.004, 0, k * 0.05 - 0.03, s * (z - 0.009), '#434b2b', 0.0015);
    box(x * 1.1, 0.026, 0.002, 0, -0.03, s * (z - 0.0088), '#c8a23a', 0.0008);
  }
  const handle = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(
      [
        [-0.055, y - 0.024],
        [-0.052, y - 0.006],
        [0.052, y - 0.006],
        [0.055, y - 0.024],
      ].map(([a, b]) => new THREE.Vector3(a, b, 0)),
      false,
      'catmullrom',
      0.1,
    ),
    30,
    0.005,
    8,
  );
  parts.push(paint(handle, '#2f3521'));
  const g = new THREE.Group();
  g.add(painted(parts, { roughness: 0.55, metalness: 0.35 }));
  return g;
}
/** A long-handled digging shovel, lying along z with the blade ahead (-z) and its hollow side up. */
function shovel() {
  const wood: THREE.BufferGeometry[] = [],
    steel: THREE.BufferGeometry[] = [],
    ash = new THREE.Color('#8a6238'),
    worn = new THREE.Color('#a98352'),
    R = rng(31),
    rod = (r0: number, r1: number, z0: number, z1: number, y0: number, y1: number, rings = 14) => {
      const g = new THREE.CylinderGeometry(r1, r0, 1, 14, rings, false).rotateX(Math.PI / 2).translate(0, 0, 0.5),
        p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const t = p.getZ(i);
        p.setXYZ(i, p.getX(i), p.getY(i) + y0 + (y1 - y0) * t * t * (3 - 2 * t), z0 + (z1 - z0) * t);
      }
      g.computeVertexNormals();
      return g;
    };
  // The grain runs along the handle, and hands have polished it where they hold it.
  const grain = (g: THREE.BufferGeometry) =>
    tint(g, (x, y, z) => {
      const hand = Math.max(0, 1 - Math.abs(z - 0.02) / 0.16, 1 - Math.abs(z - 0.42) / 0.12);
      return ash.clone().lerp(worn, hand * 0.8).multiplyScalar(0.8 + 0.25 * Math.sin(x * 900 + y * 700 + z * 5) + 0.1 * R()); // prettier-ignore
    });
  wood.push(grain(rod(0.0165, 0.0165, -0.24, 0.46, 0.028, 0.03, 30)));
  wood.push(grain(new THREE.CapsuleGeometry(0.0145, 0.09, 6, 14).rotateZ(Math.PI / 2).translate(0, 0.03, 0.535)));
  const metal = (g: THREE.BufferGeometry, at: (z: number) => number) =>
    tint(g, (x, y, z) =>
      new THREE.Color('#4a4238')
        .lerp(new THREE.Color('#9a9a98'), at(z))
        .lerp(new THREE.Color('#6b4a30'), 0.35 * Math.max(0, Math.sin(x * 61 + z * 47) * Math.sin(z * 90 + x * 33))),
    );
  for (const s of [-1, 1]) {
    // the yoke that holds the crosspiece
    const arm = new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.008, 0.03, 0.44),
        new THREE.Vector3(s * 0.03, 0.03, 0.475),
        new THREE.Vector3(s * 0.052, 0.03, 0.51),
        new THREE.Vector3(s * 0.054, 0.03, 0.54),
      ]),
      14,
      0.0065,
      8,
    );
    steel.push(metal(arm, () => 0.15));
  }
  steel.push(metal(rod(0.0195, 0.0195, 0.41, 0.455, 0.03, 0.03, 2), () => 0.15));
  steel.push(metal(rod(0.017, 0.0205, -0.31, -0.13, 0.012, 0.0285), () => 0.12)); // socket
  // The blade: hollow across, with rolled treads at the top and a rounded point that the soil keeps bright.
  const blade = new THREE.BoxGeometry(0.2, 0.004, 0.28, 18, 1, 22),
    p = blade.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const s = 0.5 - p.getZ(i) / 0.28, // 0 at the treads, 1 at the point
      half = s < 0.45 ? 1 : Math.sqrt(Math.max(0.0025, 1 - ((s - 0.45) / 0.55) ** 2.2)),
      u = p.getX(i) / 0.1,
      tread = s < 0.06 ? (1 - s / 0.06) * 0.012 * Math.abs(u) : 0,
      rib = Math.max(0, 1 - Math.abs(u) / 0.22) * Math.max(0, 1 - s / 0.55) * 0.012;
    p.setXYZ(
      i,
      u * 0.1 * half,
      p.getY(i) + (u * half) ** 2 * 0.026 + s * s * 0.022 + tread + rib - 0.012,
      -0.27 - s * 0.28,
    );
  }
  blade.computeVertexNormals();
  steel.push(metal(blade, z => 0.15 + 0.75 * Math.max(0, Math.min(1, (-z - 0.36) / 0.13))));
  const g = new THREE.Group();
  g.add(painted(wood, { roughness: 0.55 }), painted(steel, { roughness: 0.6, metalness: 0.5 }));
  return g;
}
function chair(A: Assets) {
  const parts: THREE.BufferGeometry[] = [];
  const R = rng(21);
  const wood = (g: THREE.BufferGeometry, swap: boolean) => {
    parts.push(boxUV(g, 0.6, R(), R(), swap));
  };
  const turned = (from: THREE.Vector3, to: THREE.Vector3, r: number) => {
    const n = 14,
      L = from.distanceTo(to),
      pts: THREE.Vector2[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      pts.push(new THREE.Vector2(r * (0.72 + 0.28 * Math.sin(t * Math.PI) + (i === 3 || i === 11 ? 0.16 : 0)), t * L));
    }
    const g = new THREE.LatheGeometry(pts, 12);
    g.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()),
    );
    g.translate(from.x, from.y, from.z);
    wood(g, false);
  };
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const s of [-1, 1]) {
    turned(V(s * 0.225, 0, 0.21), V(s * 0.2, 0.46, 0.19), 0.02);
    turned(V(s * 0.205, 0, -0.2), V(s * 0.185, 0.46, -0.18), 0.02);
    turned(V(s * 0.185, 0.44, -0.18), V(s * 0.195, 1, -0.245), 0.018);
    turned(V(s * 0.214, 0.2, 0.2), V(s * 0.196, 0.2, -0.19), 0.011);
  }
  turned(V(-0.212, 0.26, 0.2), V(0.212, 0.26, 0.2), 0.012);
  turned(V(-0.196, 0.15, -0.19), V(0.196, 0.15, -0.19), 0.011);
  const seat = new RoundedBoxGeometry(0.47, 0.034, 0.45, 4, 0.014),
    p = seat.attributes.position;
  for (let i = 0; i < p.count; i++)
    if (p.getY(i) > 0) p.setY(i, p.getY(i) - 0.012 * Math.exp(-(p.getX(i) ** 2 + p.getZ(i) ** 2) / 0.02));
  seat.computeVertexNormals();
  seat.translate(0, 0.462, 0);
  wood(seat, false);
  for (const y of [0.64, 0.78, 0.92]) {
    const slat = new THREE.BoxGeometry(0.375, 0.07, 0.013, 14, 2, 1).toNonIndexed(),
      q = slat.attributes.position;
    for (let i = 0; i < q.count; i++) q.setZ(i, q.getZ(i) - 0.028 * (1 - (q.getX(i) / 0.19) ** 2));
    slat.computeVertexNormals();
    slat.translate(0, y, -0.18 - (y - 0.44) * 0.116);
    wood(slat, true);
  }
  return new THREE.Mesh(
    flat(parts.map(g => (g.deleteAttribute('uv1'), g))),
    pbr(A.tex('old_wood_floor'), { metalness: 0, color: '#c9a27c' }),
  );
}
