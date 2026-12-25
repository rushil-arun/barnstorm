/** Gets every shader and texture onto the GPU before the first frame, without freezing the page: programs link in the
 *  driver's own threads while we wait, textures go up a few per task. */
import * as THREE from 'three';
import type { Timers } from '../timers.ts';

export interface View {
  scene: THREE.Scene;
  camera: THREE.Camera;
}
const BUDGET = 12; // ms of work per task
const isMesh = (o: THREE.Object3D): o is THREE.Mesh =>
  o instanceof THREE.Mesh || o instanceof THREE.Points || o instanceof THREE.Sprite;

/** Every material reachable from a post-processing pass, including the private ones. */
function materialsIn(root: object): THREE.Material[] {
  const seen = new Set<object>(),
    out: THREE.Material[] = [];
  const walk = (o: object, depth: number) => {
    if (seen.has(o) || depth > 5) return;
    seen.add(o);
    if (o instanceof THREE.Material) out.push(o);
    else if (!(
      o instanceof THREE.Texture ||
      o instanceof THREE.WebGLRenderTarget ||
      o instanceof THREE.WebGLRenderer ||
      ArrayBuffer.isView(o) ||
      o instanceof THREE.Scene ||
      o instanceof THREE.Camera
    ))
      for (const v of o instanceof Map ? o.values() : Object.values(o))
        if (typeof v === 'object' && v !== null) walk(v as object, depth + 1);
  };
  walk(root, 0);
  return out;
}
interface Program {
  name: string;
  program: WebGLProgram;
  getUniforms(): unknown;
}
/** three's own check asks for logs, about 100 ms per program even when all is well; this asks only on failure. */
function verify(gl: WebGLRenderingContext | WebGL2RenderingContext, p: Program): void {
  if (gl.getProgramParameter(p.program, gl.LINK_STATUS))
    p.getUniforms(); // looks up locations now, not mid-frame
  else {
    const logs = (gl.getAttachedShaders(p.program) ?? []).map(s => gl.getShaderInfoLog(s));
    console.error(`env: shader ${p.name} failed: ${gl.getProgramInfoLog(p.program)} ${logs.join(' ')}`);
  }
}
const CAST = {
  [THREE.FrontSide]: THREE.BackSide,
  [THREE.BackSide]: THREE.FrontSide,
  [THREE.DoubleSide]: THREE.DoubleSide,
};
/** three builds its shadow materials privately, copying these fields; the same settings yield the same program. */
function shadowTwin(o: THREE.Mesh, m: THREE.Material): THREE.Material {
  const t = (o.customDepthMaterial as THREE.MeshDepthMaterial | undefined) ?? new THREE.MeshDepthMaterial();
  t.side = m.shadowSide ?? CAST[m.side];
  t.map = (m as THREE.MeshStandardMaterial).map ?? null; // even when opaque
  t.alphaTest = m.alphaToCoverage ? 0.5 : m.alphaTest;
  return t;
}
/** Asks for every program of the post-processing passes; returns at once, the driver links them in the background. */
export function compilePasses(
  renderer: THREE.WebGLRenderer,
  passes: object[],
  final: THREE.Material[],
): Set<THREE.Material> {
  const tri = new THREE.BufferGeometry(),
    flat = new THREE.OrthographicCamera(),
    target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }),
    out = new Set<THREE.Material>();
  tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  tri.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  for (const m of passes.flatMap(materialsIn)) {
    renderer.setRenderTarget(final.includes(m) ? null : target); // the output colour space is part of the program
    renderer.compile(new THREE.Mesh(tri, m), flat);
    out.add(m);
  }
  renderer.setRenderTarget(null);
  target.dispose();
  return out;
}
export async function warmUp(
  renderer: THREE.WebGLRenderer,
  timers: Timers,
  views: View[],
  passes: object[],
  final: THREE.Material[],
  extra: THREE.Texture[],
  onProgress?: (f: number) => void,
): Promise<void> {
  const textures = new Set(extra),
    jobs: (() => void)[] = [],
    twins = new Set<string>(),
    target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }),
    waiting = new Set<THREE.Material>();
  /** Compiles `o` as if it wore `m`. */
  const wearing = (o: THREE.Mesh, m: THREE.Material, camera: THREE.Camera, scene: THREE.Scene) => {
    const own = o.material;
    o.material = m;
    compile(o, camera, scene);
    o.material = own;
  };
  const compile = (o: THREE.Object3D, camera: THREE.Camera, scene?: THREE.Scene) => {
    renderer.setRenderTarget(target);
    for (const m of renderer.compile(o, camera, scene)) waiting.add(m);
    renderer.setRenderTarget(null);
  };
  for (const { scene, camera } of views) {
    const kinds = new Set<string>();
    scene.traverse(o => {
      if (!isMesh(o)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) textures.add(v);
        const shape = `${o instanceof THREE.InstancedMesh}${o instanceof THREE.SkinnedMesh}${Object.keys(o.geometry.attributes).join()}${o.receiveShadow}`,
          kind = m.uuid + shape;
        if (kinds.has(kind)) continue;
        kinds.add(kind);
        jobs.push(() => wearing(o, m, camera, scene));
        if (!o.castShadow || scene !== views[0].scene) continue;
        const map = (m as THREE.MeshStandardMaterial).map,
          own = o.customDepthMaterial,
          key = [own?.uuid, m.shadowSide ?? m.side, map?.channel, m.alphaTest > 0 || m.alphaToCoverage, shape].join();
        if (twins.has(key)) continue;
        twins.add(key);
        jobs.push(() => wearing(o, shadowTwin(o, m), camera, scene));
      }
    });
  }
  for (const m of compilePasses(renderer, passes, final)) waiting.add(m);
  jobs.push(() => lap('compile'));
  for (const t of textures) jobs.push(() => renderer.initTexture(t));
  let from = performance.now();
  const lap = (name: string) => {
    performance.measure(`env:warm-${name}`, { start: from });
    from = performance.now();
  };
  const total = jobs.length;
  for (let i = 0; i < total;) {
    const until = performance.now() + BUDGET;
    do jobs[i++]();
    while (i < total && performance.now() < until);
    onProgress?.((0.5 * i) / total);
    await timers.sleep(0);
  }
  lap('submit');
  const all = waiting.size;
  for (;;) {
    for (const m of waiting) {
      const p = (renderer.properties.get(m) as { currentProgram?: { isReady(): boolean } }).currentProgram;
      if (!p || p.isReady()) waiting.delete(m);
    }
    onProgress?.(0.5 + 0.5 * (1 - waiting.size / all));
    if (!waiting.size) break;
    await timers.sleep(15);
  }
  lap('link');
  let until = performance.now() + BUDGET;
  for (const p of (renderer.info.programs ?? []) as unknown as Program[]) {
    verify(renderer.getContext(), p);
    if (performance.now() < until) continue;
    await timers.sleep(0);
    until = performance.now() + BUDGET;
  }
  lap('check');
  target.dispose();
}
