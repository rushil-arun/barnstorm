/** Scanned plants inside the yard; hedges, trees and rocks beyond the fence. */
import * as THREE from 'three';
import type { Assets } from '../api.ts';
import type { GameMap, Mat } from '../../shared/map.ts';
import { rng } from '../../shared/math.ts';
import { YARD, beyond } from '../../shared/constants.ts';
import { HOLE_R, type Hole } from '../../shared/dig.ts';
import { type Ground, groundHeight } from './ground.ts';
import { noise } from './noise.ts';
import { bakeImpostor, type Impostor, impostorMesh } from './impostors.ts';
import { type PlantLook, plantMaterial } from './plants.ts';

type P2 = [number, number];
type Remap = (m: THREE.MeshStandardMaterial) => THREE.MeshStandardMaterial;
const WALLS: ReadonlySet<Mat> = new Set<Mat>(['stone', 'fence', 'barnboard', 'brick', 'concrete', 'iron']);
/** Draws nothing on screen, only into shadow maps. */
function shadowOnly(m: THREE.InstancedMesh): void {
  const n = m.count;
  m.count = 0;
  m.onBeforeShadow = () => (m.count = n);
  m.onAfterShadow = () => (m.count = 0);
}
export interface Foliage {
  group: THREE.Group;
  dig(h: Hole): void; // digs up the plants that stood there
  level(): void;
}
export async function createFoliage(
  renderer: THREE.WebGLRenderer,
  assets: Assets,
  map: GameMap,
  ground: Ground,
  pause: () => Promise<void>,
): Promise<Foliage> {
  const group = new THREE.Group(),
    R = rng(21),
    dummy = new THREE.Object3D(),
    cache = new Map<string, THREE.MeshStandardMaterial>();
  const inst = (meshes: THREE.Mesh[], f: Remap, list: THREE.Matrix4[], cast: boolean) => {
    const made: THREE.InstancedMesh[] = [];
    if (!list.length) return made;
    const M = new THREE.Matrix4();
    for (const src of meshes) {
      const im = new THREE.InstancedMesh(src.geometry, f(src.material as THREE.MeshStandardMaterial), list.length);
      list.forEach((x, i) => im.setMatrixAt(i, M.multiplyMatrices(x, src.matrixWorld)));
      im.castShadow = cast;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      group.add(im);
      made.push(im);
    }
    return made;
  };
  const tufts: { im: THREE.InstancedMesh; i: number; m: THREE.Matrix4; x: number; z: number }[] = [];
  const gone = new Set<(typeof tufts)[number]>(),
    zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const parts = (model: string, node: string): THREE.Mesh[] => {
    const g = assets.model(model),
      n = g.getObjectByName(node),
      o: THREE.Mesh[] = [];
    if (!n) throw new Error(`env: ${model} has no node ${node}`);
    n.position.set(0, n.position.y, 0);
    g.updateMatrixWorld(true);
    n.traverse(x => {
      if (x instanceof THREE.Mesh) o.push(x);
    });
    return o;
  };
  const place = (x: number, z: number, s: number, tilt = 0.06, y = 0) => {
    dummy.position.set(x, groundHeight(x, z) + y, z);
    dummy.rotation.set((R() - 0.5) * tilt, R() * 6.283, (R() - 0.5) * tilt);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };
  const leaf =
    (L: PlantLook): Remap =>
    m => {
      const key = m.uuid + L.tint;
      let r = cache.get(key);
      if (!r) cache.set(key, (r = plantMaterial(m, m.alphaTest > 0 ? L : { ...L, trans: 0, up: 0, tint: '#cdbda6' })));
      return r;
    };
  /** Plants that digging removes. */
  const plants = (meshes: THREE.Mesh[], tint: string, list: THREE.Matrix4[]) => {
    for (const im of inst(meshes, leaf({ trans: 1, sway: 0.25, tint, up: 0.55 }), list, false))
      list.forEach((l, k) => {
        const m = new THREE.Matrix4();
        im.getMatrixAt(k, m);
        tufts.push({ im, i: k, m, x: l.elements[12], z: l.elements[14] });
      });
  };
  const tuft = (
    names: string[],
    model: string,
    n: number,
    tint: string,
    pick: (x: number, z: number) => number,
    s0: number,
    s1: number,
  ) => {
    const lists = names.map((): THREE.Matrix4[] => []);
    for (let i = 0, g = 0; i < n && g < n * 40; g++) {
      const x = YARD.x + (R() * 2 - 1) * YARD.hx,
        z = (R() * 2 - 1) * YARD.hz;
      if (R() > pick(x, z)) continue;
      lists[i++ % names.length].push(place(x, z, s0 + R() * (s1 - s0)));
    }
    names.forEach((nm, i) => plants(parts(model, nm), tint, lists[i]));
  };
  const walls = map.pieces.filter(p => p.p[1] - p.h[1] < 0.3 && WALLS.has(p.mat));
  const nearWall = (x: number, z: number) => {
    let b = 9;
    for (const p of walls)
      b = Math.min(
        b,
        Math.hypot(Math.max(0, Math.abs(x - p.p[0]) - p.h[0]), Math.max(0, Math.abs(z - p.p[2]) - p.h[2])),
      );
    return b;
  };
  const g1 = (s: string) => `grass_medium_01_${s}_LOD0`;
  tuft(
    [g1('small_a'), g1('small_b')],
    'grass_medium_01',
    170,
    '#c9cf8a',
    (x, z) => (ground.grassAt(x, z) > 0.35 ? 0.12 + 1.2 * noise(x / 14, z / 14, 2) ** 3 : 0),
    0.5,
    0.85,
  );
  tuft(
    [g1('tall_a'), g1('tall_b'), g1('tall_c')],
    'grass_medium_01',
    330,
    '#d6cf94',
    (x, z) => {
      const d = nearWall(x, z);
      return ground.grassAt(x, z) > 0.05 && d > 0.05 && d < 0.55 ? 1 : 0;
    },
    0.55,
    1,
  );
  tuft(
    ['a', 'c', 'e'].map(s => `grass_medium_02_${s}`),
    'grass_medium_02',
    90,
    '#e6cf96',
    (x, z) => (ground.grassAt(x, z) > 0.3 ? noise(x / 20 + 0.5, z / 20, 1) ** 2 : 0),
    0.5,
    0.9,
  );
  tuft(
    ['medium_a', 'small_a', 'tall_a'].map(s => `nettle_plant_${s}_LOD0`),
    'nettle_plant',
    80,
    '#bfc78a',
    (x, z) => {
      const d = nearWall(x, z);
      return ground.pathAt(x, z) < 0.2 && d > 0.08 && d < 0.5 && noise(x / 12, z / 12, 3) > 0.5 ? 1 : 0;
    },
    0.55,
    0.95,
  );

  const out = beyond,
    offDrive = (x: number, z: number) => !(x > 50 && Math.abs(z - 8) < 8);
  const ring = (n: number, a: number, b: number, ok: (x: number, z: number) => boolean) => {
    const o: P2[] = [];
    for (let g = 0; o.length < n && g < n * 60; g++) {
      const x = YARD.x + (R() * 2 - 1) * (YARD.hx + b),
        z = (R() * 2 - 1) * (YARD.hz + b),
        d = out(x, z);
      if (d >= a && d <= b && ok(x, z) && !o.some(p => Math.hypot(p[0] - x, p[1] - z) < 2.2)) o.push([x, z]);
    }
    return o;
  };
  const sector = (p: P2) =>
    Math.abs(p[0] - YARD.x) * YARD.hz > Math.abs(p[1]) * YARD.hx ? (p[0] > YARD.x ? 0 : 1) : p[1] > 0 ? 2 : 3; // one batch per side of the farm, so frustum culling works
  const drop = (model: string, node: string, list: P2[], s0: number, s1: number, f: Remap, cast: boolean, y = 0) => {
    const ms = parts(model, node);
    for (let k = 0; k < 4; k++)
      inst(
        ms,
        f,
        list.filter(p => sector(p) === k).map(p => place(p[0], p[1], s0 + R() * (s1 - s0), 0.08, y)),
        cast,
      );
  };
  const half = (l: P2[], k: number) => l.filter((_, i) => i % 2 === k);
  const grove = (x: number, z: number) => noise(x / 85 + 0.13, z / 85 + 0.7, 0) > 0.5 && offDrive(x, z);
  /** Hedgerow woods along field boundaries: overlapping crowns, never a lone orchard row. */
  const belts = () => {
    const o: P2[] = [];
    for (const [r, step] of [
      [62, 5],
      [98, 4.2],
      [140, 5],
      [185, 6],
    ])
      for (let a = 0; a < 6.283; a += step / r) {
        const w = r * (1 + 0.16 * Math.sin(a * 3 + r) + 0.07 * Math.sin(a * 7 + r * 2)),
          x = YARD.x + Math.cos(a) * w * 1.1,
          z = Math.sin(a) * w;
        if (noise(a * 0.9 + r * 0.37, r * 0.11, 0) < (r > 90 ? 0.4 : 0.53) || !offDrive(x, z)) continue;
        for (let k = 0; k < 2; k++) o.push([x + (R() - 0.5) * 9, z + (R() - 0.5) * 9]);
      }
    return o;
  };
  const near = ring(16, 3, 13, grove),
    mid = ring(26, 15, 60, grove),
    far = belts();
  const oak = leaf({ trans: 1.1, sway: 0.035, tint: '#a3a068', up: 0.35 }),
    island = leaf({ trans: 1.1, sway: 0.035, tint: '#a89a68', up: 0.35 });
  // Full trees to look at, a quarter of the triangles to cast the shadow.
  const tree = (model: string, list: P2[], s0: number, s1: number, f: Remap) => {
    const spots = list.map(p => ({ k: sector(p), m: place(p[0], p[1], s0 + R() * (s1 - s0), 0.08) })),
      full = parts(model, `${model}_LOD0`),
      low = parts(model, `${model}_LOD1`);
    for (let k = 0; k < 4; k++) {
      const l = spots.filter(s => s.k === k).map(s => s.m),
        from = group.children.length;
      inst(full, f, l, false);
      const mid = group.children.length;
      if (mid > from) inst(low, f, l, true);
      for (const im of group.children.slice(mid)) if (im instanceof THREE.InstancedMesh) shadowOnly(im);
    }
  };
  tree('tree_small_02', half(near, 0), 1.35, 2.1, oak);
  tree('island_tree_02', half(near, 1), 1.6, 2.5, island);
  const card = async (model: string, node: string, tint: string, yaw: number) => {
    const o = assets.model(model).getObjectByName(node);
    if (!o) throw new Error(`env: ${model} has no node ${node}`);
    o.position.set(0, o.position.y, 0);
    await pause();
    return bakeImpostor(renderer, o, tint, yaw);
  };
  const crowns = [
      await card('tree_small_02', 'tree_small_02_LOD0', '#7b7c4c', 0),
      await card('tree_small_02', 'tree_small_02_LOD0', '#6c7148', 2.1),
      await card('tree_small_02', 'tree_small_02_LOD0', '#857a48', 4.4),
      await card('island_tree_02', 'island_tree_02_LOD0', '#80764a', 1),
    ],
    scrub = [
      await card('searsia_lucida', 'searsia_lucida_a_LOD0', '#6d6d42', 0),
      await card('searsia_lucida', 'searsia_lucida_c_LOD0', '#6d6d42', 2),
      await card('searsia_lucida', 'searsia_lucida_d_LOD0', '#6d6d42', 4),
    ],
    cards = new Map<Impostor, THREE.Matrix4[]>();
  await pause();
  const put = (I: Impostor, x: number, z: number, high: number, sink: number) => {
    const k = high / I.size[1];
    dummy.position.set(x, groundHeight(x, z) - sink * high, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(k * (0.75 + R() * 0.7) * (R() < 0.5 ? -1 : 1), k, k);
    dummy.updateMatrix();
    cards.set(I, [...(cards.get(I) ?? []), dummy.matrix.clone()]);
  };
  // Mostly round-headed trees of very mixed height, their trunks lost in scrub.
  for (const [x, z] of [...mid, ...far]) {
    put(crowns[R() < 0.12 ? 3 : Math.floor(R() * 3)], x, z, 4 + 11 * R() ** 1.6, 0.06 + R() * 0.12);
    for (let k = 0; k < 2; k++)
      put(scrub[Math.floor(R() * 3)], x + (R() - 0.5) * 6, z + (R() - 0.5) * 6, 1.6 + R() * 2.8, 0.08);
  }
  for (const [I, l] of cards) group.add(impostorMesh(I, l));
  ['a', 'b', 'c', 'd', 'e', 'f', 'g'].forEach((v, i) =>
    drop(
      'searsia_lucida',
      `searsia_lucida_${v}_LOD0`,
      ring(9, 0.9, 14, (x, z) => noise(x / 30, z / 30, 2) > 0.42 && offDrive(x, z)),
      i > 4 ? 1 : 0.8,
      i > 4 ? 1.8 : 1.3,
      leaf({ trans: 1, sway: 0.08, tint: '#b4b472', up: 0.35 }),
      i < 5,
    ),
  );
  drop(
    'shrub_04',
    'shrub_04',
    ring(26, 0.6, 5, offDrive),
    1,
    2,
    leaf({ trans: 1, sway: 0.12, tint: '#c6bf80', up: 0.35 }),
    false,
  );
  const same: Remap = m => m;
  drop('boulder_01', 'boulder_01', ring(9, 1.2, 14, offDrive), 0.7, 1.6, same, true, -0.12);
  drop('tree_stump_01', 'tree_stump_01', ring(4, 1.5, 9, offDrive), 0.8, 1.1, same, true, -0.03);
  drop('dead_tree_trunk', 'dead_tree_trunk', ring(4, 2, 10, offDrive), 1.2, 1.9, same, true, 0.02);
  // Potato plants on the beds. The other buried things have a stake beside them (`buildings.ts`).
  const beds = map.stashes.filter(s => s.kinds.includes('potato'));
  for (const [node, turn, size] of [
    ['tall_a', 0, 2.3],
    ['medium_a', 1.6, 3.2],
  ] as const)
    plants(
      parts('nettle_plant', `nettle_plant_${node}_LOD0`),
      '#dfe8a0',
      beds.flatMap(s =>
        [0, 2.1, 4.2].map(a => place(s.x + Math.cos(a + turn) * 0.4, s.z + Math.sin(a + turn) * 0.4, size, 0.3)),
      ),
    );
  return {
    group,
    dig(h) {
      for (const t of tufts)
        if (!gone.has(t) && Math.hypot(t.x - h.x, t.z - h.z) < HOLE_R) {
          gone.add(t);
          t.im.setMatrixAt(t.i, zero);
          t.im.instanceMatrix.needsUpdate = true;
        }
    },
    level() {
      for (const t of gone) {
        t.im.setMatrixAt(t.i, t.m);
        t.im.instanceMatrix.needsUpdate = true;
      }
      gone.clear();
    },
  };
}
