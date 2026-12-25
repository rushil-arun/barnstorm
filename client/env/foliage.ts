/** Scanned plants inside the yard; hedges, trees and rocks beyond the fence. */
import * as THREE from 'three';
import type { Assets } from '../api.ts';
import type { GameMap, Mat } from '../../shared/map.ts';
import { rng } from '../../shared/math.ts';
import { type Ground, groundHeight, noise } from './ground.ts';
import { type PlantLook, plantMaterial } from './plants.ts';

type P2 = [number, number];
type Remap = (m: THREE.MeshStandardMaterial) => THREE.MeshStandardMaterial;
const WALLS: ReadonlySet<Mat> = new Set<Mat>(['stone', 'fence', 'barnboard', 'brick', 'concrete', 'iron']);
export function createFoliage(assets: Assets, map: GameMap, ground: Ground): THREE.Group {
  const group = new THREE.Group(),
    R = rng(21),
    dummy = new THREE.Object3D(),
    cache = new Map<string, THREE.MeshStandardMaterial>();
  const inst = (meshes: THREE.Mesh[], f: Remap, list: THREE.Matrix4[], cast: boolean) => {
    if (!list.length) return;
    const M = new THREE.Matrix4();
    for (const src of meshes) {
      const im = new THREE.InstancedMesh(src.geometry, f(src.material as THREE.MeshStandardMaterial), list.length);
      list.forEach((x, i) => im.setMatrixAt(i, M.multiplyMatrices(x, src.matrixWorld)));
      im.castShadow = cast;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      group.add(im);
    }
  };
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
      const x = (R() * 2 - 1) * 38,
        z = (R() * 2 - 1) * 32;
      if (R() > pick(x, z)) continue;
      lists[i++ % names.length].push(place(x, z, s0 + R() * (s1 - s0)));
    }
    names.forEach((nm, i) => inst(parts(model, nm), leaf({ trans: 1, sway: 0.25, tint, up: 0.55 }), lists[i], false));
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
    [g1('mid_b'), g1('small_a'), g1('mid_c'), g1('small_b')],
    'grass_medium_01',
    620,
    '#c9cf8a',
    (x, z) => (ground.grassAt(x, z) > 0.35 ? 0.12 + 1.2 * noise(x / 14, z / 14, 2) ** 3 : 0),
    0.5,
    0.85,
  );
  tuft(
    [g1('tall_a'), g1('tall_b'), g1('tall_c'), g1('mid_b')],
    'grass_medium_01',
    520,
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
    260,
    '#e6cf96',
    (x, z) => (ground.grassAt(x, z) > 0.3 ? noise(x / 20 + 0.5, z / 20, 1) ** 2 : 0),
    0.5,
    0.9,
  );
  tuft(
    ['medium_a', 'small_a', 'tall_a'].map(s => `nettle_plant_${s}_LOD0`),
    'nettle_plant',
    130,
    '#bfc78a',
    (x, z) => {
      const d = nearWall(x, z);
      return ground.pathAt(x, z) < 0.2 && d > 0.08 && d < 0.5 && noise(x / 12, z / 12, 3) > 0.5 ? 1 : 0;
    },
    0.55,
    0.95,
  );

  const out = (x: number, z: number) => Math.max(Math.abs(x) - 38, Math.abs(z) - 32),
    offDrive = (x: number, z: number) => !(x > 30 && Math.abs(z - 8) < 8);
  const ring = (n: number, a: number, b: number, ok: (x: number, z: number) => boolean) => {
    const o: P2[] = [];
    for (let g = 0; o.length < n && g < n * 60; g++) {
      const x = (R() * 2 - 1) * (38 + b),
        z = (R() * 2 - 1) * (32 + b),
        d = out(x, z);
      if (d >= a && d <= b && ok(x, z) && !o.some(p => Math.hypot(p[0] - x, p[1] - z) < 2.2)) o.push([x, z]);
    }
    return o;
  };
  const sector = (p: P2) => (Math.abs(p[0]) * 32 > Math.abs(p[1]) * 38 ? (p[0] > 0 ? 0 : 1) : p[1] > 0 ? 2 : 3); // one batch per side of the farm, so frustum culling works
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
  const near = ring(24, 3, 15, grove),
    mid = ring(120, 15, 85, grove),
    far = ring(330, 85, 190, (x, z) => noise(x / 120, z / 120 + 0.2, 1) > 0.47);
  const oak = leaf({ trans: 1.1, sway: 0.035, tint: '#b9b56a', up: 0.35 }),
    island = leaf({ trans: 1.1, sway: 0.035, tint: '#c4b16a', up: 0.35 });
  drop('tree_small_02', 'tree_small_02_LOD0', half(near, 0), 1.35, 2.1, oak, true);
  drop('island_tree_02', 'island_tree_02_LOD0', half(near, 1), 1.6, 2.5, island, true);
  drop('tree_small_02', 'tree_small_02_LOD1', half(mid, 0), 1.4, 2.6, oak, false);
  drop('island_tree_02', 'island_tree_02_LOD1', half(mid, 1), 1.8, 3, island, false);
  {
    // Distant woods: lumpy canopies are enough once they sit in haze.
    const g = new THREE.IcosahedronGeometry(1, 3),
      p = g.attributes.position,
      v = new THREE.Vector3(),
      m = new THREE.MeshLambertMaterial({ color: '#2f3014' });
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const k = 0.72 + 0.55 * noise(v.x * 0.7 + v.y * 0.4, v.z * 0.7 + 0.2, 2);
      p.setXYZ(i, v.x * k, (v.y * k + 0.75) * 0.95, v.z * k);
    }
    g.computeVertexNormals();
    for (let k = 0; k < 4; k++) {
      const l = far.filter(q => sector(q) === k);
      if (!l.length) continue;
      const im = new THREE.InstancedMesh(g, m, l.length);
      l.forEach((q, i) => im.setMatrixAt(i, place(q[0], q[1], 3.2 + R() * 3.4, 0, -0.6)));
      im.computeBoundingSphere();
      group.add(im);
    }
  }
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
  return group;
}
