/** Bullet holes and scorch marks: instanced quads from a small procedural atlas. */
import * as THREE from 'three';
import type { V3 } from '../../shared/math.ts';
import { rng } from '../../shared/math.ts';

type Kind = 0 | 1 | 2 | 3; // splintered wood, dented metal, chipped masonry or earth, scorch
const MAX = 260,
  CELL = 128;
function atlas(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = CELL * 4;
  c.height = CELL;
  const x = c.getContext('2d')!,
    R = rng(4);
  const blob = (cx: number, r: number, jag: number, fill: string, n = 26, sx = 1, sy = 1) => {
    x.fillStyle = fill;
    x.beginPath();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.283,
        q = r * (1 - jag * R());
      x.lineTo(cx + Math.cos(a) * q * sx, 64 + Math.sin(a) * q * sy);
    }
    x.fill();
  };
  const soft = (cx: number, r: number, stops: [number, string][]) => {
    const g = x.createRadialGradient(cx, 64, 0, cx, 64, r);
    for (const [t, s] of stops) g.addColorStop(t, s);
    x.fillStyle = g;
    x.fillRect(cx - 64, 0, 128, 128);
  };
  blob(64, 40, 0.75, 'rgba(196,152,98,.95)', 22, 0.45, 1.35);
  blob(64, 24, 0.55, 'rgba(120,82,46,1)', 18, 0.6, 1.2);
  blob(64, 13, 0.3, 'rgba(8,5,3,1)');
  soft(192, 40, [
    [0, 'rgba(20,18,16,.9)'],
    [0.45, 'rgba(60,56,52,.75)'],
    [0.6, 'rgba(210,205,196,.8)'],
    [0.8, 'rgba(110,104,96,.35)'],
    [1, 'rgba(90,84,78,0)'],
  ]);
  blob(192, 11, 0.15, 'rgba(4,4,4,1)');
  soft(320, 60, [
    [0, 'rgba(70,60,50,.7)'],
    [0.5, 'rgba(120,108,92,.35)'],
    [1, 'rgba(120,108,92,0)'],
  ]);
  blob(320, 32, 0.6, 'rgba(158,144,124,.95)', 20);
  blob(320, 19, 0.4, 'rgba(52,44,36,1)', 14);
  soft(448, 64, [
    [0, 'rgba(6,5,4,.95)'],
    [0.4, 'rgba(12,10,8,.8)'],
    [0.75, 'rgba(22,18,14,.35)'],
    [1, 'rgba(22,18,14,0)'],
  ]);
  for (let i = 0; i < 60; i++) {
    const a = R() * 6.283,
      r = 20 + R() * 40;
    x.strokeStyle = `rgba(8,6,5,${(0.35 * R()).toFixed(2)})`;
    x.lineWidth = 1 + R() * 3;
    x.beginPath();
    x.moveTo(448 + Math.cos(a) * 12, 64 + Math.sin(a) * 12);
    x.lineTo(448 + Math.cos(a) * r, 64 + Math.sin(a) * r);
    x.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
export interface Decals {
  mesh: THREE.Mesh;
  hole(p: V3, n: V3, kind: Kind, size: number, piece: number): void;
  scorch(p: V3, r: number): void;
  drop(piece: number): void;
  /** Removes the marks on open ground around a place. */
  wipe(x: number, z: number, r: number): void;
  clear(): void;
}
export function createDecals(): Decals {
  const g = new THREE.PlaneGeometry(1, 1),
    cell = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
  g.setAttribute('aCell', cell);
  const m = new THREE.MeshStandardMaterial({
    map: atlas(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    roughness: 0.95,
  });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCell;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = vec2((uv.x + aCell) * 0.25, uv.y);');
  };
  const mesh = new THREE.InstancedMesh(g, m, MAX);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  const owner = new Int32Array(MAX).fill(-1),
    zero = new THREE.Matrix4().makeScale(0, 0, 0),
    o = new THREE.Object3D(),
    t = new THREE.Vector3(),
    R = rng(9);
  let next = 0;
  for (let i = 0; i < MAX; i++) mesh.setMatrixAt(i, zero);
  const put = (p: V3, n: V3, kind: Kind, size: number, piece: number, lift: number) => {
    const i = next;
    next = (next + 1) % MAX;
    owner[i] = piece;
    o.position.set(p[0] + n[0] * lift, p[1] + n[1] * lift, p[2] + n[2] * lift);
    o.up.set(0, Math.abs(n[1]) > 0.9 ? 0 : 1, Math.abs(n[1]) > 0.9 ? 1 : 0);
    o.lookAt(t.set(p[0] + n[0] * 2, p[1] + n[1] * 2, p[2] + n[2] * 2));
    if (kind) o.rotateZ(R() * 6.283);
    o.scale.setScalar(size);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    cell.setX(i, kind);
    mesh.instanceMatrix.needsUpdate = cell.needsUpdate = true;
  };
  return {
    mesh,
    hole: (p, n, k, s, piece) => put(p, n, k, s * 3, piece, 0.004),
    scorch: (p, r) => put([p[0], Math.max(0, p[1]), p[2]], [0, 1, 0], 3, r * 2.6, -1, 0.02 + R() * 0.01),
    drop(piece) {
      for (let i = 0; i < MAX; i++)
        if (owner[i] === piece) {
          owner[i] = -1;
          mesh.setMatrixAt(i, zero);
          mesh.instanceMatrix.needsUpdate = true;
        }
    },
    wipe(x, z, r) {
      for (let i = 0; i < MAX; i++) {
        if (owner[i] >= 0) continue;
        mesh.getMatrixAt(i, o.matrix);
        t.setFromMatrixPosition(o.matrix);
        if (t.y > 0.4 || Math.hypot(t.x - x, t.z - z) > r + o.matrix.getMaxScaleOnAxis() / 2) continue;
        mesh.setMatrixAt(i, zero);
        mesh.instanceMatrix.needsUpdate = true;
      }
    },
    clear() {
      owner.fill(-1);
      for (let i = 0; i < MAX; i++) mesh.setMatrixAt(i, zero);
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}
