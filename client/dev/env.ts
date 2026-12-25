/** ?cam=<preset>&q=<quality>. Drag to look, WASD/QE to fly, B blows a hole where you look. window.dev: view(name), bench(n), blow(r). */
import * as THREE from 'three';
import type { Environment, Quality } from '../api.ts';
import { loadAssets } from '../assets.ts';
import { createEnvironment, TIERS } from '../env/index.ts';
import { buildMap } from '../../shared/map.ts';
import { World } from '../../shared/world.ts';
import { type V3, viewDir } from '../../shared/math.ts';

const CAMS: Record<string, [number, number, number, number, number]> = {
  yard: [3, 1.7, 13, 0.75, 0.02],
  yard2: [-6, 1.7, -9, -2.3, 0.03],
  barn_out: [2, 1.7, 9, 1.25, 0.06],
  barn_in: [-15, 1.7, -7.5, 3.05, 0.03],
  barn_in2: [-19, 1.7, 7, -0.55, 0.05],
  loft: [-18, 4.8, -8, -2.6, -0.1],
  house: [7, 1.7, 2, -0.75, 0.08],
  house_in: [12.6, 1.7, -11.5, -2.7, 0],
  silo_top: [-1.5, 11.4, -20, -2.55, -0.25],
  shed: [7, 1.7, 17, -1.5, 0],
  spawn: [-31, 1.7, 20, -0.8, 0],
  sunward: [-4, 1.7, -4, -2.75, 0.04],
  grass: [2, 1.3, 19, 0.6, -0.3],
  fence: [30, 1.7, 22, -2.4, 0],
  wall: [-6.6, 1.6, 3.2, 1.45, 0],
  brick: [15, 1.6, -2.6, 0.3, 0],
};
const P = new URLSearchParams(location.search),
  info = document.getElementById('i')!,
  r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
document.body.append(r.domElement);
if (new URLSearchParams(location.search).has('cold')) {
  // Defeats the browser's shader cache: a fresh constant in every program makes this a first visit.
  const gl = r.getContext(),
    source = gl.shaderSource.bind(gl),
    create = gl.createShader.bind(gl),
    verts = new WeakSet<WebGLShader>(), // asking the GL for a shader's type would stall on every compile
    k = (Math.random() * 1e6 + 1e6).toFixed(3);
  gl.createShader = type => {
    const s = create(type);
    if (s && type === gl.VERTEX_SHADER) verts.add(s);
    return s;
  };
  gl.shaderSource = (s, src) => {
    const vert = verts.has(s),
      i = src.lastIndexOf('void main');
    const body = src.indexOf('{', i) + 1;
    source(
      s,
      src.slice(0, body) +
        (vert ? ` if (gl_VertexID < -${k.slice(0, 7)}) return;` : ` if (gl_FragCoord.x < -${k}) discard;`) +
        src.slice(body),
    );
  };
}
const long: string[] = [];
new PerformanceObserver(l => {
  for (const e of l.getEntries()) if (e.duration > 100) long.push(`${e.startTime.toFixed(0)}+${e.duration.toFixed(0)}`);
}).observe({ type: 'longtask', buffered: true });
const map = buildMap(),
  world = new World(map),
  assets = await loadAssets(r, (f, l) => {
    info.textContent = `${Math.round(f * 100)}% ${l}`;
  }),
  t0 = performance.now(),
  env: Environment = await createEnvironment(r, assets, map, (P.get('q') as Quality | null) ?? 'high'),
  built = performance.now() - t0;
await env.warm();
const warmed = new Set(r.info.programs?.map(p => p.id)),
  slow: string[] = [];
if (P.has('trace')) {
  // Which GL calls block during the first frame?
  const gl = r.getContext() as unknown as Record<string, unknown>;
  for (const k in gl) {
    const f = gl[k];
    if (typeof f !== 'function') continue;
    gl[k] = (...a: unknown[]) => {
      const t = performance.now(),
        out = (f as (...a: unknown[]) => unknown).apply(gl, a),
        ms = performance.now() - t;
      if (ms > 4) slow.push(`${k} ${ms.toFixed(0)} @${t.toFixed(0)}`);
      return out;
    };
  }
}
let yaw = 0,
  pitch = 0;
const c = env.camera,
  keys = new Set<string>(),
  size = () => env.resize(innerWidth, innerHeight, Number(P.get('dpr') ?? devicePixelRatio));
addEventListener('resize', size);
size();
const view = (n: string) => {
  const v = CAMS[n];
  c.position.set(v[0], v[1], v[2]);
  yaw = v[3];
  pitch = v[4];
};
view(P.get('cam') ?? 'yard');
const blow = (rad = 2.2) => {
  const o = c.position.toArray(),
    d = viewDir(yaw, pitch),
    h = world.raycast(o, d, 80);
  if (!h) return 0;
  const at: V3 = [o[0] + d[0] * h.t, o[1] + d[1] * h.t, o[2] + d[2] * h.t],
    ids = map.pieces
      .filter(
        p =>
          world.alive[p.id] &&
          p.mat !== 'invisible' &&
          p.mat !== 'car' &&
          Math.hypot(p.p[0] - at[0], p.p[1] - at[1], p.p[2] - at[2]) < rad,
      )
      .map(p => p.id);
  const falls = map.pieces
    .filter(
      p =>
        world.alive[p.id] &&
        !ids.includes(p.id) &&
        p.mat !== 'invisible' &&
        p.mat !== 'car' &&
        p.p[1] > at[1] &&
        Math.hypot(p.p[0] - at[0], p.p[2] - at[2]) < rad * 0.7 &&
        p.p[1] < at[1] + rad * 1.6,
    )
    .map(p => p.id);
  for (const i of [...ids, ...falls]) world.alive[i] = 0;
  const t = performance.now();
  env.breakPieces(ids, at, 0.8);
  env.fallPieces(falls);
  env.scorch([at[0], 0, at[2]], 2);
  return `${ids.length}+${falls.length} in ${(performance.now() - t).toFixed(1)}ms`;
};
const aim = () => {
  c.rotation.set(pitch, yaw, 0, 'YXZ');
};
/** GPU+CPU cost per frame: renders n frames back to back and waits for the GPU. */
const bench = (n = 30) => {
  const gl = r.getContext(),
    px = new Uint8Array(4),
    sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  aim();
  env.render(0.001, { hurt: 0, flash: 0, ads: 0 });
  sync();
  const t = performance.now();
  for (let i = 0; i < n; i++) env.render(0.001, { hurt: 0, flash: 0, ads: 0 });
  const cpu = (performance.now() - t) / n;
  sync();
  return {
    ms: +((performance.now() - t) / n).toFixed(2),
    cpu: +cpu.toFixed(2),
    px: `${r.domElement.width}x${r.domElement.height}`,
    ...env.stats(),
  };
};
performance.mark('env:end');
Object.assign(window, {
  dev: {
    view,
    bench,
    blow,
    env,
    r,
    THREE,
    TIERS,
    long,
    slow,
    late: () => r.info.programs?.filter(p => !warmed.has(p.id)).map(p => `${p.name} ${p.cacheKey.slice(0, 160)}`),
    cams: Object.keys(CAMS),
    look: (y: number, p: number) => {
      yaw = y;
      pitch = p;
    },
    quality: (q: Quality) => env.setQuality(q),
  },
});
addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'KeyB') blow();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('mousemove', e => {
  if (e.buttons) {
    yaw -= e.movementX * 0.003;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * 0.003));
  }
});
let last = performance.now(),
  fps = 60;
const fx = { hurt: Number(P.get('hurt') ?? 0), flash: 0, ads: 0 };
const loop = (now: number) => {
  const dt = Math.min(0.25, Math.max(0.001, (now - last) / 1000));
  last = now;
  fps += (1 / dt - fps) * 0.05;
  const s = dt * (keys.has('ShiftLeft') ? 20 : 6),
    f = viewDir(yaw, pitch);
  c.position.x +=
    (f[0] * (+keys.has('KeyW') - +keys.has('KeyS')) + Math.cos(yaw) * (+keys.has('KeyD') - +keys.has('KeyA'))) * s;
  c.position.y += (f[1] * (+keys.has('KeyW') - +keys.has('KeyS')) + (+keys.has('KeyE') - +keys.has('KeyQ'))) * s;
  c.position.z +=
    (f[2] * (+keys.has('KeyW') - +keys.has('KeyS')) - Math.sin(yaw) * (+keys.has('KeyD') - +keys.has('KeyA'))) * s;
  aim();
  env.render(dt, fx);
  const st = env.stats();
  if (!P.has('clean'))
    info.textContent = `${fps.toFixed(0)} fps  ${st.draws} draws  ${(st.tris / 1e6).toFixed(2)}M tris  ${r.domElement.width}x${r.domElement.height}  built ${built.toFixed(0)}ms`;
  else info.textContent = '';
  requestAnimationFrame(loop);
};
requestAnimationFrame(loop);
