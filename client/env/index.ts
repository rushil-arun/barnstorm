import * as THREE from 'three';
import type { Assets, CreateEnvironment, Environment, Quality } from '../api.ts';
import { BARN, type GameMap, type Mat, NOT_DRAWN } from '../../shared/map.ts';
import { Timers } from '../timers.ts';
import { HOLE_R } from '../../shared/dig.ts';
import { World } from '../../shared/world.ts';
import type { V3 } from '../../shared/math.ts';
import { patchThree, processSky, SKY_GLSL, sunDir, U, VOL, volTex } from './lighting.ts';
import { createBuildings } from './buildings.ts';
import { createGround, startMask } from './ground.ts';
import { createGrass } from './grass.ts';
import { createFoliage } from './foliage.ts';
import { createDebris } from './debris.ts';
import { createDecals } from './decals.ts';
import { compilePasses, warmUp } from './warm.ts';
import { createPost, type PostQuality } from './post.ts';

interface Tier extends PostQuality {
  near: number;
  far: number;
  grass: number;
  dpr: number;
}
export const TIERS: Record<Quality, Tier> = {
  low: { near: 1024, far: 2048, grass: 0.4, dpr: 0.8, msaa: 2, ao: 'off', shafts: 0, bloom: true },
  medium: { near: 1536, far: 3072, grass: 0.65, dpr: 1, msaa: 2, ao: 'half', shafts: 10, bloom: true },
  high: { near: 2048, far: 4096, grass: 1, dpr: 1.15, msaa: 2, ao: 'half', shafts: 14, bloom: true },
  ultra: { near: 3072, far: 6144, grass: 1, dpr: 2, msaa: 4, ao: 'full', shafts: 26, bloom: true },
};
const STAGES = 12;
/** Painted while the assets download. */
let mask: ReturnType<typeof startMask> | null = startMask();
const SUN = new THREE.Color(1, 0.71, 0.42).multiplyScalar(8.5);

function createSun(scene: THREE.Scene) {
  const light = (bias: number, normalBias: number) => {
    const l = new THREE.DirectionalLight(0xffffff, 1);
    l.color.copy(SUN);
    l.castShadow = true;
    l.shadow.autoUpdate = false;
    l.shadow.bias = bias;
    l.shadow.normalBias = normalBias;
    scene.add(l, l.target);
    return l;
  };
  const near = light(-0.0001, 0.014),
    far = light(-0.00018, 0.04),
    look = new THREE.Matrix4().lookAt(sunDir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)),
    inv = look.clone().invert(),
    v = new THREE.Vector3();
  const aim = (l: THREE.DirectionalLight, c: THREE.Vector3, back: number) => {
    l.target.position.copy(c);
    l.position.copy(c).addScaledVector(sunDir, back);
    l.updateMatrixWorld();
    l.target.updateMatrixWorld();
  };
  {
    // The far map covers the whole farm once and for all, so it never shimmers.
    const b = new THREE.Box3();
    for (const x of [-40, 60])
      for (const y of [0, 11]) for (const z of [-34, 34]) b.expandByPoint(v.set(x, y, z).applyMatrix4(inv));
    const c = b.getCenter(v).clone().applyMatrix4(look),
      s = b.getSize(new THREE.Vector3()),
      k = far.shadow.camera;
    k.left = -s.x / 2;
    k.right = s.x / 2;
    k.bottom = -s.y / 2;
    k.top = s.y / 2;
    k.near = 1;
    k.far = 200;
    k.updateProjectionMatrix();
    aim(far, c, 130);
  }
  const R = 13,
    k = near.shadow.camera;
  k.left = k.bottom = -R;
  k.right = k.top = R;
  k.near = 1;
  k.far = 110;
  k.updateProjectionMatrix();
  return {
    near,
    far,
    follow(cam: THREE.PerspectiveCamera) {
      // snapped to whole texels
      const t = (2 * R) / near.shadow.mapSize.x,
        f = cam
          .getWorldDirection(v)
          .setY(0)
          .normalize()
          .multiplyScalar(R * 0.72)
          .add(cam.position)
          .applyMatrix4(inv);
      f.x = Math.round(f.x / t) * t;
      f.y = Math.round(f.y / t) * t;
      aim(near, f.applyMatrix4(look), 60);
    },
    size(n: number, m: number) {
      for (const [l, s] of [
        [near, n],
        [far, m],
      ] as const) {
        if (l.shadow.mapSize.x === s) continue;
        l.shadow.mapSize.set(s, s);
        l.shadow.map?.dispose();
        l.shadow.map = null;
        l.shadow.needsUpdate = true;
      }
      near.shadow.radius = (0.022 * n) / (2 * R);
      far.shadow.radius = (0.035 * m) / 90;
    },
  };
}
function createSky(sky: THREE.Texture, shift: number): THREE.Mesh {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { tSky: { value: sky }, uShift: { value: shift } },
    vertexShader:
      'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix*mat4(mat3(viewMatrix))*vec4(position,1.0); gl_Position = p.xyww; }',
    fragmentShader: `varying vec3 vD; uniform sampler2D tSky; uniform float uShift; ${SKY_GLSL} void main(){ vec2 uv = skyUv(normalize(vD), uShift); vec3 r = pow(textureGrad(tSky, uv, vec2(dFdx(uv.y),0.0), vec2(0.0,dFdy(uv.y))).rgb, vec3(2.2)); gl_FragColor = vec4(min(r/max(1.0-r,vec3(.004)), vec3(60.0)), 1.0); }`,
  });
  const s = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), m);
  s.frustumCulled = false;
  s.renderOrder = 50;
  return s;
}
interface Volume {
  update(dead: number[]): void;
  /** Sends a few changed slices per frame: the whole texture at once costs a visible hitch. */
  upload(): void;
}
function createVolume(renderer: THREE.WebGLRenderer, map: GameMap, world: World): Volume {
  const w = new Worker(new URL('./volume.worker.ts', import.meta.url), { type: 'module' }),
    solid = map.pieces.filter(p => !NOT_DRAWN.has(p.mat) && p.mat !== 'glass' && p.mat !== 'fence'),
    boxes = new Float32Array(solid.length * 17),
    [nx, ny, nz] = VOL.n,
    slice = nx * ny * 2,
    data = volTex.image.data as Uint8Array;
  solid.forEach((p, i) => {
    const b = world.boxes[p.id];
    boxes.set([p.id, ...b.p, ...b.h, ...b.ax, ...b.ay, ...b.az, b.r], i * 17);
  });
  w.postMessage({ init: { boxes, min: VOL.min, cell: VOL.cell, n: VOL.n, sun: sunDir.toArray() } });
  let busy = false,
    next: number[] | null = null,
    fresh: Uint8Array | null = null,
    z = 0;
  const go = (d: number[]) => {
    busy = true;
    w.postMessage({ dead: d });
  };
  w.onmessage = (e: MessageEvent<{ out: Uint8Array }>) => {
    fresh = e.data.out;
    z = 0;
    busy = false;
    if (next) {
      const d = next;
      next = null;
      go(d);
    }
  };
  const same = (a: Uint8Array, o: number) => {
    for (let i = o; i < o + slice; i++) if (a[i] !== data[i]) return false;
    return true;
  };
  return {
    update: d => {
      if (busy) next = d;
      else go(d);
    },
    upload() {
      if (!fresh) return;
      const props = renderer.properties.get(volTex) as { __webglTexture?: WebGLTexture };
      if (!props.__webglTexture) {
        data.set(fresh); // nothing on the GPU yet: three makes the first upload itself
        volTex.needsUpdate = true;
        fresh = null;
        return;
      }
      const gl = renderer.getContext() as WebGL2RenderingContext;
      let sent = 0;
      for (; z < nz && sent < 12; z++) {
        const o = z * slice;
        if (same(fresh, o)) continue;
        if (!sent++) {
          renderer.state.activeTexture(gl.TEXTURE0);
          renderer.state.bindTexture(gl.TEXTURE_3D, props.__webglTexture);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        }
        const part = fresh.subarray(o, o + slice);
        data.set(part, o);
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z, nx, ny, 1, gl.RG, gl.UNSIGNED_BYTE, part);
      }
      if (z >= nz) fresh = null;
    },
  };
}
/** Lanterns, the covered car, and motes drifting in the barn. */
function createExtras(
  assets: Assets,
  map: GameMap,
  far: THREE.DirectionalLight,
): { group: THREE.Group; tick(t: number): void } {
  const group = new THREE.Group(),
    lights: THREE.PointLight[] = [];
  // One more lantern than the map lists: it hangs from the ridge, out of reach, to give the loft a warm middle.
  const loft: V3 = [BARN.x + 0.9, 6.35, BARN.z - 5.6];
  [...map.lamps, loft].forEach(p => {
    const g = assets.model('Lantern_01');
    g.position.set(p[0], p[1] - 0.15, p[2]);
    group.add(g);
    g.traverse(o => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = false;
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.name.includes('glass')) {
          const e = m.clone();
          e.emissive.set('#ff9a3c');
          e.emissiveIntensity = 5;
          e.transparent = true;
          e.opacity = 0.55;
          o.material = e;
        }
      }
    });
    const l = new THREE.PointLight('#ffb873', 7, 12, 1.7);
    l.position.set(p[0], p[1], p[2]);
    lights.push(l);
    group.add(l);
    const top =
        p === loft
          ? BARN.ridge - 0.6
          : p[0] === BARN.x
            ? p[1] < BARN.loft
              ? BARN.loft - 0.06
              : BARN.eave - 0.25
            : p[1] + 0.6,
      r = new THREE.Mesh(
        new THREE.CylinderGeometry(0.004, 0.004, Math.max(0.05, top - p[1] - 0.12), 5),
        new THREE.MeshStandardMaterial({ color: '#2a2622', roughness: 0.7 }),
      );
    r.position.set(p[0], (top + p[1] + 0.12) / 2, p[2]);
    group.add(r);
  });
  const car = assets.model('covered_car');
  car.position.set(...map.car.p);
  car.rotation.y = map.car.yaw;
  group.add(car);
  const N = 700,
    a = new Float32Array(N * 3),
    g = new THREE.BufferGeometry();
  for (let i = 0; i < N; i++) a.set([((i * 0.754877) % 1) - 0.5, (i * 0.56984) % 1, ((i * 0.438579) % 1) - 0.5], i * 3);
  g.setAttribute('position', new THREE.BufferAttribute(a, 3));
  // Motes show only where the sun reaches them, as soft specks a few pixels wide at most.
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: U.uTime, uF: { value: null }, uFm: { value: far.shadow.matrix } },
    vertexShader: /* glsl */ `uniform float uTime; uniform mat4 uFm; varying vec3 vS; varying float vA;
      void main(){ vec3 p = position + .03*sin(uTime*vec3(.21,.17,.19)+position.yzx*40.0); p.y = fract(p.y-uTime*.004); p = p*vec3(${BARN.w}.0,6.0,${BARN.l}.0)+vec3(${BARN.x}.0,.2,${BARN.z}.0);
        vS = (uFm*vec4(p,1.0)).xyz; vec4 v = viewMatrix*vec4(p,1.0); float d = max(.01,-v.z); gl_Position = projectionMatrix*v; float s = 9.0/d; gl_PointSize = clamp(s,1.5,7.0); vA = min(1.0,s/1.5)*smoothstep(.3,1.0,d)*(1.0-smoothstep(5.0,12.0,d))*(.4+.6*fract(position.x*91.0)); }`,
    fragmentShader: /* glsl */ `precision highp sampler2DShadow; uniform sampler2DShadow uF; varying vec3 vS; varying float vA;
      void main(){ float r = length(gl_PointCoord-.5)*2.0; gl_FragColor = vec4(vec3(1.0,.72,.42)*.55*vA*smoothstep(1.0,.0,r)*texture(uF, vec3(vS.xy,vS.z-.0006)), 1.0); }`,
  });
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  group.add(pts);
  return {
    group,
    tick(t) {
      lights.forEach((l, i) => (l.intensity = 7 * (0.92 + 0.08 * Math.sin(t * 9 + i * 2) * Math.sin(t * 5.3 + i))));
      m.uniforms.uF.value = far.shadow.map?.depthTexture ?? null;
      pts.visible = m.uniforms.uF.value !== null;
    },
  };
}
const HOLE: Partial<Record<Mat | 'ground' | 'metal' | 'wood', 1 | 2>> = {
  metalroof: 1,
  iron: 1,
  metal: 1,
  car: 1,
  brick: 2,
  plaster: 2,
  concrete: 2,
  stone: 2,
  shingle: 2,
  ground: 2,
};

export const createEnvironment: CreateEnvironment = async (
  renderer,
  assets,
  map,
  q0,
  onProgress,
): Promise<Environment> => {
  const timers = new Timers();
  let done = 0;
  /** Runs one step of the build in a task of its own, so the page stays responsive; timed as `env:<name>`. */
  const stage = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    await timers.sleep(0);
    const start = performance.now(),
      out = await run();
    performance.measure(`env:${name}`, { start });
    onProgress?.(Math.min(1, ++done / STAGES));
    return out;
  };
  patchThree();
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.info.autoReset = false;
  renderer.autoClear = false;
  renderer.debug.checkShaderErrors = false; // warm() reports failures without stalling
  const scene = new THREE.Scene(),
    viewScene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(64, 1, 0.08, 1400),
    viewCamera = new THREE.PerspectiveCamera(50, 1, 0.01, 12),
    world = new World(map),
    dead = new Set<number>();
  scene.add(camera);
  const pm = new THREE.PMREMGenerator(renderer),
    painted = mask ?? startMask();
  mask = null;
  pm.compileEquirectangularShader(); // links in the background while the rest is built
  const { ibl, blur, shift } = await stage('sky', () => processSky(assets.hdr));
  const sun = createSun(scene),
    viewSun = new THREE.DirectionalLight(0xffffff, 1);
  viewSun.color.copy(SUN);
  viewScene.add(viewSun, viewSun.target);
  const stat = { draws: 0, tris: 0 };
  const gl = renderer.getContext(),
    rel = new THREE.Quaternion(),
    tmp = new THREE.Vector3();
  const draw = (r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) => {
    r.setRenderTarget(target);
    r.setClearColor(0, 1);
    r.clear(true, true, false);
    r.shadowMap.autoUpdate = true;
    r.render(scene, camera);
    stat.draws = r.info.render.calls;
    stat.tris = r.info.render.triangles;
    if (viewScene.children.length > 2) {
      gl.depthRange(0, 0.02);
      r.shadowMap.autoUpdate = false;
      r.render(viewScene, viewCamera);
      gl.depthRange(0, 1);
    } // a thin slice of depth in front of the world: never clips into walls
  };
  const post = await stage('post', () =>
    createPost(renderer, scene, camera, { near: sun.near, far: sun.far, sun: SUN }, blur, draw),
  );
  post.quality(TIERS[q0]);
  compilePasses(renderer, post.passes, post.final()); // first in the driver's queue, while the scene is still being built
  const buildings = await stage('buildings', () => createBuildings(map, assets)),
    ground = await stage('mask', () => painted).then(d => stage('ground', () => createGround(assets, d))),
    grass = await stage('grass', () => createGrass(ground)),
    debris = await stage('debris', () => createDebris(map, world, buildings.looks)),
    decals = await stage('decals', () => createDecals()),
    extras = await stage('extras', () => createExtras(assets, map, sun.far)),
    volume = await stage('volume', () => createVolume(renderer, map, world)),
    foliage = await stage('foliage', () => createFoliage(renderer, assets, map, ground, () => timers.sleep(0)));
  const env = await stage('pmrem', () => pm.fromEquirectangular(ibl).texture);
  scene.environment = viewScene.environment = env;
  scene.environmentIntensity = viewScene.environmentIntensity = 1.7;
  pm.dispose();
  ibl.dispose();
  scene.add(
    createSky(assets.sky, shift),
    buildings.group,
    ground.mesh,
    ground.dug,
    grass.group,
    foliage.group,
    debris.group,
    decals.mesh,
    extras.group,
  );
  volume.update([]);
  let tier = TIERS[q0],
    W = 1,
    H = 1,
    dpr = 1,
    scale = 1,
    frame = 0,
    time = 0,
    viewLit = 1,
    volAge = 1e9,
    eye = 0.85,
    slow = 0,
    fast = 0,
    farDirty = true;
  const applySize = () => {
    const p = Math.min(dpr, tier.dpr) * scale;
    renderer.setPixelRatio(1);
    renderer.setSize(Math.max(1, Math.round(W * p)), Math.max(1, Math.round(H * p)), false);
    renderer.domElement.style.width = `${W}px`;
    renderer.domElement.style.height = `${H}px`;
    post.resize(renderer.domElement.width, renderer.domElement.height);
    camera.aspect = viewCamera.aspect = W / H;
    camera.updateProjectionMatrix();
    viewCamera.updateProjectionMatrix();
  };
  const applyTier = () => {
    sun.size(tier.near, tier.far);
    grass.setDensity(tier.grass);
    post.quality(tier);
    farDirty = true;
    applySize();
  };
  /** Holds 60 fps by trading resolution; reacts to sustained slowness only. */
  const adapt = (dt: number) => {
    if (dt > 0.1 || time < 3) return;
    slow = dt > 1 / 52 ? slow + dt : Math.max(0, slow - dt * 2);
    fast = dt < 1 / 57 ? fast + dt : 0;
    if (slow > 0.8 && scale > 0.6) {
      scale = Math.max(0.6, scale - 0.1);
      slow = fast = 0;
      applySize();
    } else if (fast > 12 && scale < 1) {
      scale = Math.min(1, scale + 0.1);
      fast = 0;
      applySize();
    }
  };
  const lightView = () => {
    camera.updateMatrixWorld();
    viewCamera.updateMatrixWorld();
    rel.copy(viewCamera.quaternion).multiply(camera.quaternion.clone().invert());
    viewSun.position.copy(sunDir).applyQuaternion(rel);
    viewSun.target.position.set(0, 0, 0);
    viewScene.environmentRotation.setFromQuaternion(rel);
    if (frame % 3 === 0) {
      const c = camera.position;
      let v = 0;
      for (const [x, y] of [
        [0, -0.1],
        [0.12, 0.05],
        [-0.12, 0],
      ])
        if (
          !world.raycast(
            [c.x + x * sunDir.z, c.y + y, c.z - x * sunDir.x],
            sunDir.toArray(),
            90,
            b => map.pieces[b.piece]?.mat === 'glass' || map.pieces[b.piece]?.mat === 'invisible',
          )
        )
          v += 1 / 3;
      viewLit += (v - viewLit) * 0.35;
    }
    U.uViewSun.value = viewLit;
    viewSun.intensity = viewLit;
  };
  /** Eyes open up in dark rooms: exposure follows the sky visibility around the camera. */
  const adaptEye = (dt: number) => {
    const [i, j, k] = VOL.n.map((n, a) =>
      Math.max(0, Math.min(n - 1, Math.floor((camera.position.getComponent(a) - VOL.min[a]) / VOL.cell))),
    );
    const o = (k * VOL.n[0] * VOL.n[1] + j * VOL.n[0] + i) * 2,
      d = volTex.image.data as Uint8Array,
      lit = Math.min(1, d[o] / 150 + d[o + 1] / 400),
      want = 0.85 * (1 + 1.5 * (1 - lit) ** 2);
    eye += (want - eye) * Math.min(1, dt * 2.5);
    return eye;
  };
  const kill = (id: number) => {
    dead.add(id);
    world.alive[id] = 0;
    buildings.kill(id);
    decals.drop(id);
  };
  /** Everything dies before any debris spawns, so no chunk picks a floor that is about to vanish. */
  const killAll = (ids: readonly number[]) => {
    const fresh = ids.filter(id => !dead.has(id));
    for (const id of fresh) kill(id);
    if (fresh.length) debris.wake(new Set(fresh));
    volAge = Math.min(volAge, 0);
    farDirty = true;
    return fresh;
  };
  applyTier();
  return {
    scene,
    camera,
    viewScene,
    viewCamera,
    sunDir: sunDir.clone(),
    breakPieces(ids, at, power) {
      const fresh = killAll(ids),
        k = Math.min(1, 26 / ids.length) * (0.6 + 0.6 * power);
      for (const id of fresh) debris.shatter(id, at, power, k);
    },
    fallPieces(ids) {
      for (const id of killAll(ids)) debris.topple(id);
    },
    resetPieces(list) {
      dead.clear();
      world.alive.fill(1);
      for (const id of list) {
        dead.add(id);
        world.alive[id] = 0;
      }
      buildings.restore(dead);
      debris.clear();
      decals.clear();
      world.holes = [];
      ground.level();
      foliage.level();
      volume.update(list);
      volAge = 1e9;
      farDirty = true;
    },
    damageDecal(p, n, mat, size, piece = -1) {
      if (mat !== 'glass' && mat !== 'invisible') decals.hole(p, n, HOLE[mat] ?? 0, size, piece);
    },
    dig(holes, fresh) {
      world.holes = [...holes];
      for (const h of fresh ? [fresh] : holes) {
        ground.dig(holes, h);
        foliage.dig(h);
        decals.wipe(h.x, h.z, HOLE_R);
      }
    },
    scorch(p: V3, r: number) {
      // A mark is flat, so it would hang over a hole like a lid.
      if (!world.holes.some(h => Math.hypot(h.x - p[0], h.z - p[2]) < HOLE_R + r)) decals.scorch(p, r);
    },
    setQuality(q) {
      tier = TIERS[q];
      scale = 1;
      applyTier();
    },
    resize(w, h, d) {
      W = Math.max(1, w);
      H = Math.max(1, h);
      dpr = d;
      applySize();
    },
    render(dt, fx) {
      time += dt;
      frame++;
      U.uTime.value = time;
      adapt(dt);
      debris.tick(dt);
      buildings.flush();
      extras.tick(time);
      if (volAge < 1e8 && (volAge += dt) > 0.25) {
        volAge = 1e9;
        volume.update([...dead]);
      }
      volume.upload();
      lightView();
      U.uCamWorld.value = camera.matrixWorld;
      tmp.copy(camera.position);
      sun.follow(camera);
      grass.follow(camera.position);
      sun.near.shadow.needsUpdate = true;
      if (farDirty || frame % 4 === 0) {
        sun.far.shadow.needsUpdate = true;
        farDirty = false;
      }
      post.set('uExposure', adaptEye(dt));
      post.set('uHurt', fx.hurt);
      post.set('uFlash', fx.flash);
      post.set('uAds', fx.ads);
      renderer.info.reset();
      post.render(dt);
    },
    stats: () => ({ ...stat }),
    async warm(report) {
      const start = performance.now();
      await warmUp(
        renderer,
        timers,
        [
          { scene, camera },
          { scene: viewScene, camera: viewCamera },
        ],
        post.passes,
        post.final(),
        [...ground.textures, assets.sky, blur, volTex],
        report,
      );
      performance.measure('env:warm', { start });
    },
  };
};
