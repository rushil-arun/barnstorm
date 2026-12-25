/** Weapon models in "gun space": barrel along -Z, y up, metres. Shared by the first-person view and other players. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Assets } from '../api.ts';
import type { WeaponId } from '../../shared/combat.ts';
import { bake, boxUV, flat, paint, pbr } from './propgen.ts';
import { type Grip, grip } from './rig.ts';

export interface Weapon {
  id: WeaponId;
  root: THREE.Group;
  parts: Record<string, THREE.Object3D>; // moving parts, animated by the owner
  right: Grip;
  left: Grip;
  muzzle: THREE.Vector3;
  sight: THREE.Vector3; // point that sits on the optical axis when aiming
  eject: THREE.Vector3;
}
const cache = new WeakMap<Assets, Map<WeaponId, Weapon>>();
export function weapon(A: Assets, id: WeaponId): Weapon {
  let all = cache.get(A);
  if (!all) cache.set(A, (all = new Map()));
  let w = all.get(id);
  if (!w) all.set(id, (w = BUILD[id](A)));
  const root = w.root.clone(true),
    parts: Weapon['parts'] = {};
  for (const k of Object.keys(w.parts)) parts[k] = root.getObjectByName(k)!;
  return { ...w, root, parts };
}
const mesh = (g: THREE.BufferGeometry, m: THREE.Material, name = '') => {
  const r = new THREE.Mesh(g, m);
  r.name = name;
  r.castShadow = r.receiveShadow = true;
  return r;
};
/** Collapse a scan into one mesh per material, rotated so that its +x becomes our -z. */
function collect(src: THREE.Object3D, pick: (name: string) => string | null, turn: THREE.Matrix4) {
  src.updateMatrixWorld(true);
  const by = new Map<string, Map<THREE.Material, THREE.BufferGeometry[]>>();
  src.traverse(o => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let name: string | null = null;
    for (let n: THREE.Object3D | null = m; n && name === null; n = n.parent) name = n.name ? pick(n.name) : null;
    if (name === null) return;
    const mats = by.get(name) ?? new Map<THREE.Material, THREE.BufferGeometry[]>();
    by.set(name, mats);
    const g = bake(m.geometry, new THREE.Matrix4().multiplyMatrices(turn, m.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    const mat = m.material as THREE.Material;
    mats.set(mat, [...(mats.get(mat) ?? []), g]);
  });
  const out: Record<string, THREE.Group> = {};
  for (const [name, mats] of by) {
    const g = new THREE.Group();
    g.name = name;
    for (const [mat, gs] of mats) g.add(mesh(mergeGeometries(gs)!, mat));
    out[name] = g;
  }
  return out;
}
/** Split off the triangles whose three corners satisfy `inside`. */
function carve(g: THREE.BufferGeometry, inside: (p: THREE.Vector3) => boolean) {
  const ix = g.index!,
    p = g.attributes.position,
    yes: number[] = [],
    no: number[] = [],
    t = new THREE.Vector3();
  for (let i = 0; i < ix.count; i += 3) {
    const tri = [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)];
    (tri.every(k => inside(t.fromBufferAttribute(p, k))) ? yes : no).push(...tri);
  }
  const make = (idx: number[]) => {
    const r = g.clone();
    r.setIndex(idx);
    return r;
  };
  return [make(yes), make(no)];
}
const TURN = new THREE.Matrix4().makeRotationY(Math.PI / 2);
const steel = (o: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color: '#2b2e33', metalness: 1, roughness: 0.34, ...o });

function rifle(A: Assets): Weapon {
  const parts = collect(
    A.model('bolt_action_rifle_7_62'),
    n => (/bolt_[ab]$/.test(n) ? 'bolt' : /bullet/.test(n) ? 'round' : /rifle_7_62/.test(n) ? 'body' : null),
    TURN,
  );
  const root = new THREE.Group();
  root.add(...Object.values(parts));
  // The magazine is modelled into the body: carve it out so it can be swapped.
  const mag = new THREE.Group();
  mag.name = 'mag';
  for (const m of [...parts.body.children] as THREE.Mesh[]) {
    const [cut, rest] = carve(m.geometry, p => p.y < 0.006 && p.z > 0.155 && p.z < 0.245);
    if (!cut.index!.count) continue;
    m.geometry = rest;
    mag.add(mesh(cut, m.material as THREE.Material));
  }
  root.add(mag);
  parts.round.visible = false;
  return {
    id: 'rifle',
    root,
    parts: { bolt: parts.bolt, mag, round: parts.round },
    right: grip([0.03, -0.012, 0.425], [-0.12, -0.14, -1], [-1, 0.2, 0], 0.72, 0.6),
    left: grip([-0.052, -0.027, 0.045], [0.78, -0.02, -0.62], [0.12, 1, 0], 0.68),
    muzzle: new THREE.Vector3(0, 0.05, -0.6),
    sight: new THREE.Vector3(0, 0.085, 0.208),
    eject: new THREE.Vector3(0.02, 0.05, 0.19),
  };
}
function pistol(A: Assets): Weapon {
  const src = A.model('service_pistol');
  src.traverse(o => {
    if (/magazine_loaded/.test(o.name) && !(o.parent && /magazine_loaded/.test(o.parent.name))) o.position.x += 0.094;
  });
  const parts = collect(
    src,
    n =>
      /slide/.test(n)
        ? 'slide'
        : /magazine/.test(n)
          ? 'mag'
          : /hammer/.test(n)
            ? 'hammer'
            : /_a$/.test(n)
              ? 'body'
              : null,
    TURN,
  );
  const root = new THREE.Group();
  root.add(...Object.values(parts));
  return {
    id: 'pistol',
    root,
    parts: { slide: parts.slide, mag: parts.mag },
    right: grip([0.022, 0.016, 0.082], [-0.14, -0.14, -1], [-1, 0, 0.1], 0.86, 0.78),
    left: grip([-0.056, -0.02, 0.055], [0.42, -0.05, -0.9], [1, 0.1, 0.35], 0.72),
    muzzle: new THREE.Vector3(0, 0.06, -0.176),
    sight: new THREE.Vector3(0, 0.0785, -0.02),
    eject: new THREE.Vector3(0.015, 0.07, -0.03),
  };
}
function hatchet(A: Assets): Weapon {
  // Handle up, blade forward (-z).
  const parts = collect(
    A.model('hatchet'),
    () => 'body',
    new THREE.Matrix4().makeRotationY(Math.PI).scale(new THREE.Vector3(1.3, 1.3, 1.3)),
  );
  const root = new THREE.Group();
  root.add(parts.body);
  return {
    id: 'hatchet',
    root,
    parts: {},
    right: grip([0.03, -0.02, 0.085], [-0.1, 0.1, -1], [-1, 0, 0], 0.95),
    left: grip([-0.03, -0.02, 0.08], [0.1, 0.1, -1], [1, 0, 0], 0.9),
    muzzle: new THREE.Vector3(0, 0.25, -0.06),
    sight: new THREE.Vector3(0, 0.1, 0),
    eject: new THREE.Vector3(),
  };
}
function grenade(A: Assets): Weapon {
  const parts = collect(A.model('stick_grenade'), () => 'body', new THREE.Matrix4());
  const root = new THREE.Group();
  root.add(parts.body);
  return {
    id: 'grenade',
    root,
    parts: {},
    right: grip([0.028, -0.075, 0.085], [-0.1, 0.1, -1], [-1, 0, 0], 0.98),
    left: grip([-0.05, -0.05, 0.1], [0.3, 0.3, -1], [1, 0, 0], 0.7),
    muzzle: new THREE.Vector3(0, 0.2, 0),
    sight: new THREE.Vector3(),
    eject: new THREE.Vector3(),
  };
}
/** Side-by-side coach gun, modelled here: walnut furniture, blued tubes, brass bead, exposed hammers. */
function shotgun(A: Assets): Weapon {
  const extrude = (pts: [number, number][], width: number, bevel: number, smooth = true) => {
    // profile in (z, y); extruded across x
    const s = new THREE.Shape();
    if (smooth)
      s.setFromPoints(
        new THREE.CatmullRomCurve3(
          pts.map(([z, y]) => new THREE.Vector3(z, y, 0)),
          true,
          'catmullrom',
          0.35,
        )
          .getPoints(90)
          .map(p => new THREE.Vector2(p.x, p.y)),
      );
    else s.setFromPoints(pts.map(([z, y]) => new THREE.Vector2(z, y)));
    const g = new THREE.ExtrudeGeometry(s, {
      depth: width - 2 * bevel,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel * 0.8,
      bevelOffset: -bevel * 0.8,
      bevelSegments: 6,
      curveSegments: 4,
    });
    g.rotateY(-Math.PI / 2); // extrusion becomes -x, z stays along the gun
    g.translate(width / 2 - bevel, 0, 0);
    return smoothNormals(g);
  };
  const wood = pbr(A.tex('brown_planks_03'), { color: '#a4623a', metalness: 0, roughness: 0.62 });
  wood.normalScale.set(0.35, 0.35);
  const metal = steel({ vertexColors: true, roughness: 0.36 });
  const grain = (g0: THREE.BufferGeometry) => {
    // Grain runs along the gun on every face, the top included.
    const g = boxUV(g0, 0.55, 0.12, 0.3, true),
      p = g.attributes.position;
    for (let i = 0; i < p.count; i++)
      g.attributes.uv.setXY(i, 0.12 + (p.getY(i) * 0.8 + p.getX(i)) * 0.55, 0.3 + p.getZ(i) * 0.55);
    return g;
  };
  const stock = grain(
    extrude(
      [
        [0.02, 0.012],
        [0.1, 0.006],
        [0.17, -0.012],
        [0.26, -0.018],
        [0.46, -0.03],
        [0.475, -0.09],
        [0.47, -0.158],
        [0.44, -0.158],
        [0.3, -0.105],
        [0.18, -0.066],
        [0.12, -0.056],
        [0.05, -0.05],
        [0.02, -0.044],
      ],
      0.042,
      0.017,
    ),
  );
  const fore = grain(
    extrude(
      [
        [-0.35, -0.012],
        [-0.36, -0.026],
        [-0.33, -0.044],
        [-0.2, -0.05],
        [-0.1, -0.048],
        [-0.095, -0.012],
      ],
      0.052,
      0.018,
    ),
  );
  const iron: THREE.BufferGeometry[] = [],
    barrels: THREE.BufferGeometry[] = [];
  const add = (l: THREE.BufferGeometry[], g: THREE.BufferGeometry, c: string) => {
    const n = g.index ? g.toNonIndexed() : g;
    n.deleteAttribute('uv');
    l.push(paint(n, c));
  };
  const tube = (r: number, z0: number, z1: number, x: number, y: number, r2 = r, open = false) => {
    const g = new THREE.CylinderGeometry(r2, r, z1 - z0, 28, 1, open);
    g.rotateX(Math.PI / 2);
    g.translate(x, y, (z0 + z1) / 2);
    return g;
  };
  add(
    iron,
    extrude(
      [
        [-0.085, 0.0],
        [-0.08, -0.05],
        [0.0, -0.052],
        [0.04, -0.046],
        [0.045, 0.01],
        [0.0, 0.026],
        [-0.03, 0.024],
        [-0.034, 0.0],
      ],
      0.05,
      0.006,
      false,
    ),
    '#a0988a',
  );
  add(
    iron,
    extrude(
      [
        [0.0, 0.026],
        [0.03, 0.02],
        [0.1, 0.004],
        [0.1, 0.001],
        [0.0, 0.012],
      ],
      0.016,
      0.003,
      false,
    ),
    '#6b6862',
  ); // tang
  for (const s of [-1, 1]) {
    // hammers and triggers
    const h = extrude(
      [
        [0.012, 0.006],
        [0.028, 0.004],
        [0.038, 0.016],
        [0.056, 0.024],
        [0.036, 0.027],
        [0.016, 0.02],
      ],
      0.008,
      0.002,
    );
    h.translate(s * 0.019, 0, 0);
    add(iron, h, '#5c5a54');
    const t = extrude(
      [
        [0.022 + s * 0.012, -0.05],
        [0.03 + s * 0.012, -0.05],
        [0.026 + s * 0.012, -0.068],
        [0.014 + s * 0.012, -0.079],
        [0.018 + s * 0.012, -0.066],
      ],
      0.006,
      0.0015,
    );
    t.translate(s * 0.006, 0, 0);
    add(iron, t, '#a8a296');
    const pin = new THREE.CylinderGeometry(0.005, 0.005, 0.056, 14);
    pin.rotateZ(Math.PI / 2);
    pin.translate(0, -0.036, s * 0.028 - 0.03);
    add(iron, pin, '#8a857a');
  }
  const guard = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(
      [
        [-0.015, -0.05],
        [-0.018, -0.075],
        [0.012, -0.092],
        [0.055, -0.088],
        [0.078, -0.066],
        [0.12, -0.06],
      ].map(([z, y]) => new THREE.Vector3(0, y, z)),
    ),
    40,
    0.0034,
    10,
  );
  guard.scale(2, 1, 1);
  add(iron, guard, '#64625c');
  for (const s of [-1, 1]) {
    add(barrels, tube(0.0142, -0.69, -0.035, s * 0.0148, 0.006, 0.0118), '#6f7680');
    add(barrels, tube(0.0092, -0.6915, -0.55, s * 0.0148, 0.006, 0.0092, true), '#060606');
    add(barrels, tube(0.0096, -0.6912, -0.691, s * 0.0148, 0.006), '#020202');
    add(barrels, tube(0.0108, -0.0352, -0.0335, s * 0.0148, 0.006), '#b08a45'); // shell heads, seen when broken open
  }
  const rib = new THREE.BoxGeometry(0.009, 0.006, 0.63);
  rib.translate(0, 0.0165, -0.36);
  add(barrels, rib, '#5c626b');
  const bead = new THREE.SphereGeometry(0.0032, 12, 10);
  bead.translate(0, 0.0225, -0.672);
  add(barrels, bead, '#d8a640');
  const root = new THREE.Group(),
    hinge = new THREE.Group();
  hinge.name = 'hinge';
  hinge.position.set(0, -0.036, -0.075);
  const top = new THREE.Group();
  top.position.copy(hinge.position).negate();
  top.add(mesh(mergeGeometries(barrels)!, metal), mesh(fore, wood));
  hinge.add(top);
  root.add(mesh(stock, wood), mesh(mergeGeometries(iron)!, metal), hinge);
  return {
    id: 'shotgun',
    root,
    parts: { hinge },
    right: grip([0.032, -0.06, 0.188], [-0.12, 0.02, -1], [-1, 0.2, 0], 0.74, 0.6),
    left: grip([-0.054, -0.072, -0.185], [0.78, -0.02, -0.62], [0.12, 1, 0], 0.62),
    muzzle: new THREE.Vector3(0, 0.006, -0.7),
    sight: new THREE.Vector3(0, 0.0315, -0.05),
    eject: new THREE.Vector3(0, 0.02, -0.03),
  };
}
/** Average normals of touching faces unless they meet at a sharp angle. */
export function smoothNormals(g0: THREE.BufferGeometry, cos = 0.62) {
  const g = flat([g0]),
    p = g.attributes.position,
    face: THREE.Vector3[] = [],
    at = new Map<string, number[]>(),
    a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    c.fromBufferAttribute(p, i + 2).sub(a);
    face.push(b.cross(c).clone());
    for (let k = i; k < i + 3; k++) {
      const key = [p.getX(k), p.getY(k), p.getZ(k)].map(x => Math.round(x * 2e4)).join();
      const l = at.get(key);
      if (l) l.push(i / 3);
      else at.set(key, [i / 3]);
    }
  }
  const n = new Float32Array(p.count * 3),
    unit = face.map(f => f.clone().normalize());
  for (let k = 0; k < p.count; k++) {
    const f = (k / 3) | 0,
      key = [p.getX(k), p.getY(k), p.getZ(k)].map(x => Math.round(x * 2e4)).join();
    a.set(0, 0, 0);
    for (const o of at.get(key)!) if (unit[o].dot(unit[f]) > cos) a.add(face[o]);
    a.normalize().toArray(n, k * 3);
  }
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return g;
}
const BUILD: Record<WeaponId, (A: Assets) => Weapon> = { rifle, shotgun, pistol, hatchet, grenade };
