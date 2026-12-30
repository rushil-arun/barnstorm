/** Particles, tracers, flashes and small debris. Everything is pooled: two draw calls of sprites, one of chunks. */
import * as THREE from 'three';
import type { Assets, Environment } from '../api.ts';
import { clamp, rng } from '../../shared/math.ts';
import { pbr } from './propgen.ts';

const F = { smoke: 0, dirt: 4, blood: 6, glow: 7, fire: 8, star: 12, streak: 13, ring: 14, chip: 15 } as const;
type V = THREE.Vector3;
interface P {
  p: V;
  v: V;
  age: number;
  life: number;
  size: number;
  grow: number;
  rot: number;
  spin: number;
  drag: number;
  grav: number;
  r: number;
  g: number;
  b: number;
  a: number;
  frame: number;
  heat: number; // >0: fire, cools over its life into smoke
  stretch: number; // seconds of motion blur along the velocity
  fadeIn: number;
  floor: boolean;
}
const VERT = /* glsl */ `
attribute vec4 aPos; attribute vec4 aCol; attribute vec4 aMisc; attribute vec3 aAxis;
varying vec2 vUv; varying vec2 vLocal; varying vec4 vCol; varying float vHeat; varying float vRot; varying float vH;
void main() {
  vec2 c = position.xy; vLocal = c; vCol = aCol; vHeat = aMisc.z; vRot = aMisc.x;
  float f = aMisc.y; vUv = (vec2(mod(f, 4.0), floor(f / 4.0)) + clamp(c * 0.5 + 0.5, 0.01, 0.99)) / 4.0;
  vec4 mv; float s = aPos.w;
  if (dot(aAxis, aAxis) > 1e-10) {
    vec3 a = (viewMatrix * vec4(aPos.xyz, 1.0)).xyz, d = mat3(viewMatrix) * aAxis; vec3 mid = a - d * (0.5 - c.y * 0.5);
    vec3 side = normalize(cross(d, mid)); mv = vec4(mid + side * c.x * s, 1.0);
  } else { float k = sin(aMisc.x), l = cos(aMisc.x); mv = viewMatrix * vec4(aPos.xyz, 1.0); mv.xy += mat2(l, k, -k, l) * c * s; }
  vH = aMisc.w; gl_Position = projectionMatrix * mv;
}`;
const FRAG = /* glsl */ `
uniform sampler2D map; uniform vec3 sunV; uniform vec3 sunC; uniform vec3 ambC; uniform float additive;
varying vec2 vUv; varying vec2 vLocal; varying vec4 vCol; varying float vHeat; varying float vRot; varying float vH;
vec3 fire(float t) { return vec3(1.0, 0.20, 0.02) * t * 2.6 + vec3(1.0, 0.45, 0.08) * pow(t, 2.5) * 4.6 + vec3(1.0, 0.85, 0.6) * pow(t, 8.0) * 9.0; }
void main() {
  vec4 t = texture2D(map, vUv); float a = t.a * vCol.a; if (a < 0.003) discard;
  if (additive > 0.5) { gl_FragColor = vec4(vCol.rgb * t.rgb * a, 1.0);
#include <tonemapping_fragment>
#include <colorspace_fragment>
    return; }
  float k = sin(vRot), l = cos(vRot); vec2 p = mat2(l, k, -k, l) * vLocal;
  // Puffs are lit as rough spheres: sunny side, shaded side, and glow when the sun is behind them.
  vec3 n = normalize(vec3(p + (t.rg - 0.5) * 1.5, 0.75)); float d = dot(n, sunV);
  vec3 lit = ambC * (0.75 + 0.25 * n.y) + sunC * (clamp(d * 0.6 + 0.4, 0.0, 1.0) * 0.8 + pow(clamp(-sunV.z, 0.0, 1.0), 4.0) * (1.0 - a) * 0.9) * mix(1.0, 0.65, t.b);
  vec3 c = vCol.rgb * lit * (0.72 + 0.4 * t.b);
  float h = clamp(vHeat * (0.15 + t.b * 1.7) - 0.28, 0.0, 1.0);
  gl_FragColor = vec4(c * (1.0 - h) + fire(h), a);
#include <tonemapping_fragment>
#include <colorspace_fragment>
}`;

class Sprites {
  readonly mesh: THREE.Mesh;
  private live: P[] = [];
  private free: P[] = [];
  private pos: THREE.InstancedBufferAttribute;
  private col: THREE.InstancedBufferAttribute;
  private misc: THREE.InstancedBufferAttribute;
  private axis: THREE.InstancedBufferAttribute;
  private geo = new THREE.InstancedBufferGeometry();
  readonly uniforms: Record<string, THREE.IUniform>;
  private max: number;
  private additive: boolean;
  constructor(max: number, additive: boolean, map: THREE.Texture) {
    this.max = max;
    this.additive = additive;
    this.geo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3),
    );
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const at = (n: string, k: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * k), k);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(n, a);
      return a;
    };
    this.pos = at('aPos', 4);
    this.col = at('aCol', 4);
    this.misc = at('aMisc', 4);
    this.axis = at('aAxis', 3);
    this.uniforms = {
      map: { value: map },
      sunV: { value: new THREE.Vector3() },
      sunC: { value: new THREE.Color() },
      ambC: { value: new THREE.Color() },
      additive: { value: additive ? 1 : 0 },
    };
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 11 : 10;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    for (let i = 0; i < max; i++)
      this.free.push({
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        age: 0,
        life: 1,
        size: 1,
        grow: 0,
        rot: 0,
        spin: 0,
        drag: 0,
        grav: 0,
        r: 1,
        g: 1,
        b: 1,
        a: 1,
        frame: 0,
        heat: 0,
        stretch: 0,
        fadeIn: 0,
        floor: false,
      });
  }
  emit(): P {
    const p = this.free.pop() ?? this.live.shift()!;
    p.age = p.grow = p.spin = p.drag = p.grav = p.heat = p.stretch = p.fadeIn = 0;
    p.rot = Math.random() * 6.28;
    p.r = p.g = p.b = p.a = p.life = 1;
    p.floor = false;
    p.v.set(0, 0, 0);
    this.live.push(p);
    return p;
  }
  update(dt: number, eye: V, floor: Floor) {
    const L = this.live;
    let w = 0;
    for (const p of L) {
      p.age += dt;
      if (p.age >= p.life) {
        this.free.push(p);
        continue;
      }
      const k = Math.exp(-p.drag * dt);
      p.v.multiplyScalar(k);
      p.v.y -= p.grav * dt;
      p.p.addScaledVector(p.v, dt);
      const y = p.floor && p.p.y < 0.4 ? floor(p.p.x, p.p.z) + 0.015 : -1e9;
      if (p.p.y < y) {
        p.p.y = y;
        p.v.y *= -0.32;
        p.v.x *= 0.6;
        p.v.z *= 0.6;
      }
      p.rot += p.spin * dt;
      p.size += p.grow * dt;
      p.grow *= Math.exp(-2.2 * dt);
      L[w++] = p;
    }
    L.length = w;
    if (!this.additive) L.sort((a, b) => b.p.distanceToSquared(eye) - a.p.distanceToSquared(eye));
    const pa = this.pos.array,
      ca = this.col.array,
      ma = this.misc.array,
      xa = this.axis.array,
      n = Math.min(w, this.max);
    for (let i = 0; i < n; i++) {
      const p = L[i],
        t = p.age / p.life,
        fade =
          (p.fadeIn > 0 ? Math.min(1, p.age / p.fadeIn) : 1) *
          (this.additive ? (1 - t) ** (p.frame === F.glow ? 2.5 : 1) : (1 - t) ** 1.7);
      pa[i * 4] = p.p.x;
      pa[i * 4 + 1] = p.p.y;
      pa[i * 4 + 2] = p.p.z;
      pa[i * 4 + 3] = p.size;
      ca[i * 4] = p.r;
      ca[i * 4 + 1] = p.g;
      ca[i * 4 + 2] = p.b;
      ca[i * 4 + 3] = p.a * fade;
      ma[i * 4] = p.rot;
      ma[i * 4 + 1] = p.frame;
      ma[i * 4 + 2] = p.heat * Math.max(0, 1 - t * 1.35);
      ma[i * 4 + 3] = 0;
      xa[i * 3] = p.v.x * p.stretch;
      xa[i * 3 + 1] = p.v.y * p.stretch;
      xa[i * 3 + 2] = p.v.z * p.stretch;
    }
    // Never draw nothing: the driver builds its pipeline on the first real draw, which must not be the first explosion.
    if (!n) pa[3] = ca[3] = 0;
    this.geo.instanceCount = Math.max(n, 1);
    for (const a of [this.pos, this.col, this.misc, this.axis]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(n, 1) * a.itemSize);
      a.needsUpdate = true;
    }
  }
}
/** 4x4 sprite sheet, painted from noise. rg = bump, b = density detail, a = coverage. */
async function atlas(rest: () => Promise<void>): Promise<THREE.Texture> {
  const S = 256,
    N = S * 4,
    d = new Uint8Array(N * N * 4),
    R = rng(77),
    G = 64,
    grid = new Float32Array(G * G).map(() => R());
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x),
      yi = Math.floor(y),
      fx = x - xi,
      fy = y - yi,
      u = fx * fx * (3 - 2 * fx),
      w = fy * fy * (3 - 2 * fy),
      g = (i: number, j: number) => grid[((((yi + j) % G) + G) % G) * G + ((((xi + i) % G) + G) % G)];
    return (g(0, 0) * (1 - u) + g(1, 0) * u) * (1 - w) + (g(0, 1) * (1 - u) + g(1, 1) * u) * w;
  };
  const fbm = (x: number, y: number) => {
    let s = 0,
      a = 0.5;
    for (let i = 0; i < 5; i++) {
      s += a * noise(x, y);
      x = x * 2.03 + 11.3;
      y = y * 2.03 + 5.7;
      a *= 0.5;
    }
    return s;
  };
  const sm = (a: number, b: number, x: number) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  for (let f = 0; f < 16; f++) {
    if (f % 2 === 0) await rest();
    const h = new Float32Array(S * S),
      cov = new Float32Array(S * S),
      ox = f * 13.7,
      spikes = Array.from({ length: 9 }, () => [R() * 6.28, 0.45 + R() * 0.5, 0.05 + R() * 0.08]);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const u = (x / S) * 2 - 1,
          v = (y / S) * 2 - 1,
          r = Math.hypot(u, v),
          i = y * S + x;
        let n = fbm(u * 2.2 + ox + 20, v * 2.2 + 20),
          a = 0;
        if (f < F.dirt) {
          const lump = fbm(u * 1.3 + ox + 40, v * 1.3 + 9);
          a = sm(1.02, 0.25, r + (lump - 0.48) * 1.5) * sm(1, 0.78, r) * (0.35 + 0.95 * n);
        } else if (f < F.blood) a = sm(0.02, 0.12, fbm(u * 5 + ox, v * 5) - 0.32 - r * 0.42);
        else if (f === F.blood) a = sm(0.0, 0.2, fbm(u * 3.4 + ox, v * 3.4) - 0.2 - r * 0.42) * 0.9;
        else if (f === F.glow) {
          a = Math.pow(Math.max(0, 1 - r * r), 2) * Math.exp(-r * r * 5.5);
          n = 1;
        } else if (f < F.star) {
          const lump = fbm(u * 1.7 + ox + 3, v * 1.7 + 31);
          n = clamp((fbm(u * 3 + ox, v * 3 + 7) - 0.2) * 1.9, 0, 1);
          a = sm(0.98, 0.45, r + (lump - 0.48) * 1.25) * sm(1, 0.85, r);
        } else if (f === F.star) {
          const th = Math.atan2(v, u);
          let s = 0;
          for (const [ang, L, w] of spikes) {
            const dA = Math.abs(Math.atan2(Math.sin(th - ang), Math.cos(th - ang)));
            s = Math.max(s, sm(L, 0, r) * Math.exp(-((dA * (0.25 + r)) ** 2) / (w * w * 0.25)));
          }
          a = clamp(s * (0.6 + n * 0.8) + Math.pow(Math.max(0, 1 - r * 1.7), 2), 0, 1);
          n = 1;
        } else if (f === F.streak) {
          a = Math.exp(-u * u * 9) * sm(1, 0.4, Math.abs(v));
          n = 1;
        } else if (f === F.ring) a = Math.exp(-(((r - 0.78) / 0.12) ** 2)) * (0.25 + n);
        else a = Math.abs(u) + Math.abs(v * 0.8 + u * 0.3) < 0.7 + (n - 0.5) * 0.5 ? 1 : 0;
        h[i] = n;
        cov[i] = clamp(a, 0, 1);
      }
    const cx = (f % 4) * S,
      cy = ((f / 4) | 0) * S;
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const i = y * S + x,
          o = ((cy + y) * N + cx + x) * 4,
          gx = h[y * S + Math.min(S - 1, x + 2)] - h[y * S + Math.max(0, x - 2)],
          gy = h[Math.min(S - 1, y + 2) * S + x] - h[Math.max(0, y - 2) * S + x],
          glow = f === F.glow || f >= F.star;
        d[o] = glow ? 255 : clamp(128 - gx * 700, 0, 255);
        d[o + 1] = glow ? 255 : clamp(128 - gy * 700, 0, 255);
        d[o + 2] = glow ? 255 : clamp(h[i] * 320 - 30, 0, 255);
        d[o + 3] = cov[i] * 255;
      }
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
interface Chunk {
  p: V;
  v: V;
  q: THREE.Quaternion;
  w: V;
  s: V;
  age: number;
  life: number;
  rest: boolean;
  streak: number; // stretch per m/s while flying: motion blur for tiny shards
}
export type Surface = 'wood' | 'stone' | 'metal' | 'glass' | 'hay' | 'soft' | 'ground' | 'player';
export const surfaceOf = (m: string): Surface => {
  if (/^(barnboard|siding|beam|floor|fence|wood)$/.test(m)) return 'wood';
  if (/^(brick|plaster|concrete|stone|shingle)$/.test(m)) return 'stone';
  if (/^(metalroof|iron|metal|car|invisible)$/.test(m)) return 'metal';
  if (m === 'glass' || m === 'hay' || m === 'player' || m === 'ground') return m;
  return 'soft';
};
const DUST: Record<Surface, [number, number, number]> = {
  wood: [0.5, 0.4, 0.29],
  stone: [0.58, 0.52, 0.46],
  metal: [0.35, 0.34, 0.33],
  glass: [0.75, 0.8, 0.82],
  hay: [0.66, 0.53, 0.28],
  soft: [0.42, 0.38, 0.33],
  ground: [0.3, 0.23, 0.15],
  player: [0.2, 0.01, 0.008],
};
const t1 = new THREE.Vector3(),
  t2 = new THREE.Vector3(),
  tq = new THREE.Quaternion(),
  tm = new THREE.Matrix4(),
  tc = new THREE.Color();
const rnd = (a = 1) => (Math.random() * 2 - 1) * a;
const CHUNKS = 260;
const SPLINTER = [0.9, 1.3, 1.8, 2.3].map(k => new THREE.Color('#d9b48a').multiplyScalar(k)); // fresh wood is paler than the board

/** Height of the ground. */
type Floor = (x: number, z: number) => number;
export class Fx {
  readonly group = new THREE.Group();
  private floor: Floor;
  private soft: Sprites;
  private glow: Sprites;
  private chunks: THREE.InstancedMesh;
  private chunk: Chunk[] = [];
  private nextChunk = 0;
  private flash = new THREE.PointLight('#ffb765', 0, 14, 1.6);
  private viewFlash = new THREE.PointLight('#ffb765', 0, 3, 1.6);
  private blast = new THREE.PointLight('#ff9a4a', 0, 45, 1.5);
  private env: Environment;
  private sun: THREE.DirectionalLight | null = null;
  private eye = new THREE.Vector3();
  /** `rest` is awaited between slices of work, to keep the page responsive while loading. */
  static async create(env: Environment, A: Assets, floor: Floor, rest: () => Promise<void>) {
    return new Fx(env, A, floor, await atlas(rest));
  }
  private constructor(env: Environment, A: Assets, floor: Floor, map: THREE.Texture) {
    this.env = env;
    this.floor = floor;
    this.soft = new Sprites(900, false, map);
    this.glow = new Sprites(700, true, map);
    // A torn sliver: tapered to uneven points, slightly bowed, showing a narrow strip of grain.
    const g = new THREE.BoxGeometry(1, 1, 1, 3, 4, 1),
      p = g.attributes.position,
      uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i),
        z = p.getZ(i),
        end = Math.abs(y) * 2,
        thin = 1 - 0.3 * end * end,
        tooth = end > 0.9 ? [-0.02, -0.2, 0.0, -0.28][Math.round((x + 0.5) * 3)] : 0; // fibres break at different lengths
      p.setXYZ(
        i,
        x * thin * (y > 0 ? 1 : 0.75) + Math.sin(y * 3) * 0.1,
        y + Math.sign(y) * tooth * (y > 0 ? 1 : 0.6),
        z * (1 - 0.55 * end * end),
      );
      uv.setXY(i, uv.getX(i) * 0.05 + 0.31, uv.getY(i) * 0.22 + 0.4);
    }
    g.computeVertexNormals();
    this.chunks = new THREE.InstancedMesh(g, pbr(A.tex('weathered_planks'), { metalness: 0 }), CHUNKS);
    this.chunks.frustumCulled = false;
    this.chunks.castShadow = this.chunks.receiveShadow = true;
    tm.makeScale(0, 0, 0);
    for (let i = 0; i < CHUNKS; i++) {
      this.chunks.setMatrixAt(i, tm);
      this.chunks.setColorAt(i, tc.set('#fff'));
      this.chunk.push({
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        q: new THREE.Quaternion(),
        w: new THREE.Vector3(),
        s: new THREE.Vector3(),
        age: 1,
        life: 0,
        rest: true,
        streak: 0,
      });
    }
    this.group.add(this.soft.mesh, this.glow.mesh, this.chunks, this.flash, this.blast);
    env.scene.add(this.group);
    env.viewScene.add(this.viewFlash);
  }
  // ---------------------------------------------------------------- building blocks
  smoke(at: V, v: V, size: number, life: number, c: readonly number[], a: number, grow = 0.8) {
    const p = this.soft.emit();
    p.p.copy(at);
    p.v.copy(v);
    p.size = size;
    p.grow = grow;
    p.life = life * (0.75 + Math.random() * 0.5);
    p.frame = F.smoke + ((Math.random() * 4) | 0);
    p.spin = rnd(0.7);
    p.drag = 2.6;
    p.grav = -0.35;
    [p.r, p.g, p.b] = c;
    p.a = a;
    p.fadeIn = 0.03;
    return p;
  }
  private spark(at: V, v: V, life: number, size: number, bright = 1) {
    const p = this.glow.emit();
    p.p.copy(at);
    p.v.copy(v);
    p.life = life;
    p.size = size;
    p.frame = F.streak;
    p.stretch = 0.02;
    p.grav = 9;
    p.drag = 1.2;
    p.floor = true;
    p.r = 14 * bright;
    p.g = 6.2 * bright;
    p.b = 1.8 * bright;
    return p;
  }
  private chip(at: V, v: V, size: number, c: readonly number[], life = 0.9) {
    const p = this.soft.emit();
    p.p.copy(at);
    p.v.copy(v);
    p.size = size;
    p.life = life;
    p.frame = F.chip;
    p.spin = rnd(18);
    p.grav = 11;
    p.drag = 0.7;
    p.floor = true;
    [p.r, p.g, p.b] = c;
    return p;
  }
  chunkAt(at: V, v: V, s: [number, number, number], colour: THREE.ColorRepresentation, life = 9) {
    const i = this.nextChunk;
    this.nextChunk = (i + 1) % CHUNKS;
    const c = this.chunk[i];
    c.p.copy(at);
    c.v.copy(v);
    c.s.set(...s);
    c.q.set(rnd(), rnd(), rnd(), rnd()).normalize();
    c.w.set(rnd(12), rnd(12), rnd(12));
    c.streak = 0;
    c.age = 0;
    c.life = life * (0.8 + Math.random() * 0.4);
    c.rest = false;
    this.chunks.setColorAt(i, tc.set(colour));
    if (this.chunks.instanceColor) this.chunks.instanceColor.needsUpdate = true;
    return c;
  }
  /** Wood torn out by a bullet: thin shards that leave point first. */
  private splinters(at: V, n: V, count: number) {
    const near = clamp(at.distanceTo(this.eye) / 3, 0.55, 1);
    for (let i = 0; i < count; i++) {
      t2.copy(n)
        .multiplyScalar(1.2 + Math.random() * 3.4)
        .add(t1.set(rnd(1.5), rnd(1.5) + 0.7, rnd(1.5)));
      const L = (0.03 + Math.random() ** 2 * 0.1) * near,
        c = this.chunkAt(
          at,
          t2,
          [L * (0.12 + Math.random() * 0.14), L, L * (0.07 + Math.random() * 0.07)],
          SPLINTER[(Math.random() * SPLINTER.length) | 0],
          4,
        );
      c.q.setFromUnitVectors(t1.set(0, 1, 0), t2.normalize());
      c.w.multiplyScalar(0.7);
      c.streak = 0.16;
    }
  }
  // ---------------------------------------------------------------- events
  muzzle(at: V, dir: V, own: boolean, big: boolean) {
    const s = (big ? 1.5 : 1) * (own ? 0.6 : 1);
    for (let i = 0; i < 2; i++) {
      const p = this.glow.emit();
      p.p.copy(at).addScaledVector(dir, 0.03 + i * 0.06 * s);
      p.life = 0.045;
      p.size = (0.3 - i * 0.1) * s * (0.8 + Math.random() * 0.5);
      p.frame = F.star;
      p.r = 16;
      p.g = 8.5;
      p.b = 3;
    }
    const q = this.glow.emit();
    q.p.copy(at);
    q.life = 0.06;
    q.size = 0.4 * s;
    q.frame = F.glow;
    q.r = 1.3;
    q.g = 0.6;
    q.b = 0.18;
    for (let i = 0; i < (big ? 5 : 3); i++) {
      t1.copy(at).addScaledVector(dir, 0.05 + i * 0.09);
      t2.copy(dir)
        .multiplyScalar(2.2 - i * 0.35)
        .add(t2.clone().set(rnd(0.25), 0.15 + Math.random() * 0.2, rnd(0.25)));
      this.smoke(t1, t2, 0.05 * s + i * 0.012, 0.9, [0.5, 0.49, 0.47], own ? 0.13 : 0.24, 0.42);
    }
    for (let i = 0; i < (big ? 9 : 3); i++) {
      t2.copy(dir).multiplyScalar(9 + Math.random() * 12);
      t2.x += rnd(2);
      t2.y += rnd(2);
      t2.z += rnd(2);
      this.spark(at, t2, 0.06 + Math.random() * 0.1, 0.0035, 0.7).floor = false;
    }
    this.flash.position.copy(at).addScaledVector(dir, 0.25);
    this.flash.intensity = big ? 46 : 28;
    if (own) {
      this.viewFlash.position.set(0.06, -0.05, -0.75).applyMatrix4(this.env.viewCamera.matrixWorld);
      this.viewFlash.intensity = 5;
    }
  }
  tracer(from: V, to: V, thin = 1) {
    const L = from.distanceTo(to);
    if (L < 3) return;
    const speed = 240,
      p = this.glow.emit();
    p.p.copy(from);
    p.v
      .copy(to)
      .sub(from)
      .multiplyScalar(speed / L);
    p.life = L / speed;
    p.p.addScaledVector(p.v, Math.min(p.life * 0.4, 0.012));
    p.life -= 0.012;
    p.size = 0.011 * thin;
    p.stretch = Math.min(0.02, p.life * 0.5);
    p.frame = F.streak;
    p.r = 7;
    p.g = 4.2;
    p.b = 1.7;
    p.a = 0.75;
  }
  impact(at: V, n: V, on: Surface, k = 1) {
    const c = DUST[on],
      out = (s: number, spread: number) =>
        t2
          .copy(n)
          .multiplyScalar(s)
          .add(t1.set(rnd(spread), rnd(spread) + 0.3, rnd(spread)));
    if (on === 'player') {
      for (let i = 0; i < 3; i++) this.smoke(at, out(1.1, 0.7), 0.05 * k, 0.4, c, 0.5, 0.55).frame = F.blood;
      for (let i = 0; i < 6 * k; i++) this.chip(at, out(1.6, 1.6), 0.006, [0.16, 0.006, 0.005], 0.5);
      return;
    }
    const puffs = on === 'metal' ? 1 : on === 'glass' ? 1 : 4;
    for (let i = 0; i < puffs; i++)
      this.smoke(at, out(0.7 + i * 0.75, 0.3), 0.045 * k + i * 0.012, 0.9, c, on === 'ground' ? 0.55 : 0.42, 0.5);
    if (on === 'metal')
      for (let i = 0; i < 9 * k; i++)
        this.spark(at, out(3 + Math.random() * 4, 3.2), 0.15 + Math.random() * 0.35, 0.0045);
    if (on === 'glass') for (let i = 0; i < 10 * k; i++) this.chip(at, out(1.4, 1.5), 0.009, [0.9, 1, 1.05]);
    if (on === 'hay' || on === 'stone' || on === 'ground' || on === 'soft') {
      const m = on === 'ground' ? 7 : 6;
      for (let i = 0; i < m * k; i++)
        this.chip(at, out(1.6 + Math.random() * 1.8, 1.3), 0.006 + Math.random() * 0.012, c, 0.8 + Math.random() * 0.5);
    }
    if (on === 'wood') this.splinters(at, n, Math.ceil(12 * k));
  }
  shatter(at: V, half: readonly number[], on: Surface) {
    const c = DUST[on],
      vol = Math.min(1.4, Math.cbrt(half[0] * half[1] * half[2]) * 3),
      where = () => t1.set(at.x + rnd(half[0]), at.y + rnd(half[1]), at.z + rnd(half[2]));
    const tone = {
      wood: '#b98d62',
      metal: '#565b60',
      hay: '#c9a75a',
      soft: '#8c7a63',
      stone: '#8d857b',
      glass: '#cfe0e4',
      ground: '#5a4630',
      player: '#400',
    }[on];
    for (let i = 0; i < 7 + 14 * vol; i++) {
      const o = where().clone(),
        v = o.clone().sub(at).multiplyScalar(3.2);
      v.x += rnd(1.4);
      v.y += 1 + Math.random() * 2;
      v.z += rnd(1.4);
      const L = 0.08 + Math.random() * 0.34 * vol;
      this.chunkAt(
        o,
        v,
        on === 'metal'
          ? [L * 0.5, L * 0.6, 0.006]
          : [0.02 + Math.random() * 0.06 * vol, L, 0.012 + Math.random() * 0.012],
        tone,
      );
    }
    for (let i = 0; i < 9; i++)
      this.smoke(where(), t2.set(rnd(0.9), Math.random() * 0.8, rnd(0.9)), 0.22 * vol + 0.08, 1.5, c, 0.4, 0.8);
  }
  dust(at: V, power: number) {
    for (let i = 0; i < 5 + power * 16; i++) {
      const a = Math.random() * 6.28,
        s = (0.6 + Math.random()) * (0.6 + power * 2.6);
      t1.copy(at).add(t2.set(Math.cos(a) * 0.3 * power, 0.05, Math.sin(a) * 0.3 * power));
      this.smoke(
        t1,
        t2.set(Math.cos(a) * s, 0.25 + Math.random() * 0.7 * power, Math.sin(a) * s),
        0.12 + power * 0.42,
        1.3 + power * 1.6,
        DUST.ground,
        0.26 + 0.12 * power,
        0.55 + power * 1.3,
      );
    }
  }
  /** A spadeful of earth, thrown out of a hole. */
  dig(at: V) {
    const c = at.clone(),
      way = Math.random() * 6.28;
    for (let i = 0; i < 70; i++) {
      const a = way + rnd(i % 3 ? 0.6 : 3.1),
        s = 0.7 + Math.random() * 1.5,
        k = 0.5 + Math.random() * 0.8;
      t1.set(c.x + rnd(0.22), c.y + 0.1 + Math.random() * 0.15, c.z + rnd(0.22));
      this.chip(t1, t2.set(Math.cos(a) * s, 2.2 + Math.random() * 1.9, Math.sin(a) * s), 0.008 + 0.022 * Math.random() ** 2, [0.13 * k, 0.088 * k, 0.055 * k], 1.1); // prettier-ignore
    }
    this.dust(c, 0.12);
  }
  explosion(at: V, r: number) {
    const k = r / 5,
      c = at.clone();
    c.y += 0.35 * k;
    this.blast.position.copy(c).setY(c.y + 0.8);
    this.blast.intensity = 1100 * k;
    this.blast.distance = 32 * Math.sqrt(k) + 8;
    const f = this.glow.emit();
    f.p.copy(c);
    f.life = 0.13;
    f.size = 3.1 * k;
    f.frame = F.glow;
    f.r = 40;
    f.g = 24;
    f.b = 11;
    // fireball: hot lumps that cool into their own smoke
    for (let i = 0; i < 34; i++) {
      t2.set(rnd(), Math.random() * 1.15 - 0.15, rnd())
        .normalize()
        .multiplyScalar((2.4 + Math.random() * 6.5) * Math.sqrt(k));
      t1.copy(c).addScaledVector(t2, 0.03);
      const p = this.smoke(
        t1,
        t2,
        (0.42 + Math.random() * 0.4) * k,
        1.25 + Math.random() * 1.1,
        [0.09, 0.08, 0.075],
        0.95,
        2.5 * k,
      );
      p.frame = F.fire + ((Math.random() * 4) | 0);
      p.heat = 0.62 + Math.random() * 0.42;
      p.drag = 3.4;
      p.grav = -1.7;
      p.fadeIn = 0.01;
    }
    // rolling column
    for (let i = 0; i < 22; i++) {
      t2.set(rnd(1.5), 1.2 + Math.random() * 3.4, rnd(1.5)).multiplyScalar(Math.sqrt(k));
      t1.copy(c).add(new THREE.Vector3(rnd(0.7), Math.random() * 0.8, rnd(0.7)).multiplyScalar(k));
      const s = 0.12 + Math.random() * 0.12,
        p = this.smoke(
          t1,
          t2,
          (0.55 + Math.random() * 0.5) * k,
          4.6 + Math.random() * 2.8,
          [s, s * 0.95, s * 0.9],
          0.78,
          1.3 * k,
        );
      p.drag = 1.1;
      p.grav = -0.55;
      p.fadeIn = 0.35;
    }
    // dust skirt along the ground
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * 6.28 + rnd(0.1),
        s = (6 + Math.random() * 6) * Math.sqrt(k);
      t1.set(at.x + Math.cos(a) * 0.4, Math.max(0.2, at.y), at.z + Math.sin(a) * 0.4);
      this.smoke(
        t1,
        t2.set(Math.cos(a) * s, 0.5 + Math.random(), Math.sin(a) * s),
        0.35 * k,
        1.9,
        [0.34, 0.27, 0.19],
        0.3,
        1.7 * k,
      ).drag = 3;
    }
    for (let i = 0; i < 70; i++) {
      t2.set(rnd(), Math.random() * 1.2, rnd())
        .normalize()
        .multiplyScalar(6 + Math.random() * 17);
      const p = this.spark(c, t2, 0.4 + Math.random() * 1.1, 0.012, 1.2);
      p.drag = 1.8;
    }
    for (let i = 0; i < 26; i++) {
      t2.set(rnd(), 0.4 + Math.random(), rnd())
        .normalize()
        .multiplyScalar(5 + Math.random() * 8);
      this.chip(c, t2, 0.02 + Math.random() * 0.04, [0.16, 0.12, 0.08], 2.2);
    }
  }
  fuse(at: V) {
    if (Math.random() < 0.7) this.spark(at, t2.set(rnd(1.2), Math.random() * 1.6, rnd(1.2)), 0.22, 0.004, 0.9);
    if (Math.random() < 0.25) this.smoke(at, t2.set(rnd(0.1), 0.4, rnd(0.1)), 0.025, 0.8, [0.6, 0.6, 0.6], 0.3, 0.22);
  }
  /** One red blink, seen from any side. */
  beacon(at: V) {
    const p = this.glow.emit();
    p.p.copy(at);
    p.life = 0.13;
    p.size = 0.11;
    p.frame = F.glow;
    p.r = 3;
    p.g = 0.12;
    p.b = 0.04;
  }
  update(dt: number, camera: THREE.Camera) {
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    if (!this.sun)
      this.env.scene.traverse(
        o => (o as THREE.DirectionalLight).isDirectionalLight && (this.sun ??= o as THREE.DirectionalLight),
      );
    const k = this.sun ? this.sun.intensity / Math.PI : 1.2;
    for (const s of [this.soft, this.glow]) {
      (s.uniforms.sunV.value as V).copy(this.env.sunDir).transformDirection(camera.matrixWorldInverse);
      if (this.sun) (s.uniforms.sunC.value as THREE.Color).copy(this.sun.color).multiplyScalar(k);
      (s.uniforms.ambC.value as THREE.Color).setRGB(0.42, 0.47, 0.6).multiplyScalar(k * 0.62);
      s.update(dt, t1.setFromMatrixPosition(camera.matrixWorld), this.floor);
    }
    this.flash.intensity *= Math.exp(-dt * 42);
    this.viewFlash.intensity *= Math.exp(-dt * 42);
    this.blast.intensity *= Math.exp(-dt * 7.5);
    let dirty = false;
    this.chunk.forEach((c, i) => {
      if (c.age >= c.life) return;
      c.age += dt;
      const fade = clamp((c.life - c.age) * 2.5, 0, 1);
      if (c.rest && fade === 1) return;
      dirty = true;
      if (!c.rest) {
        c.v.y -= 9.8 * dt;
        c.p.addScaledVector(c.v, dt);
        const w = c.w.length();
        if (w > 0.01) c.q.premultiply(tq.setFromAxisAngle(t1.copy(c.w).divideScalar(w), w * dt));
        const flat = Math.min(c.s.x, c.s.z) * 0.5 + 0.004 + (c.p.y < 0.4 ? this.floor(c.p.x, c.p.z) : 0);
        if (c.p.y < flat) {
          c.p.y = flat;
          c.v.y = Math.abs(c.v.y) * 0.3;
          c.v.x *= 0.55;
          c.v.z *= 0.55;
          c.w.multiplyScalar(0.5);
          if (c.v.lengthSq() < 0.25) {
            // settle flat on the ground
            t1.set(0, 1, 0).applyQuaternion(c.q).setY(0).normalize();
            c.q.setFromUnitVectors(t2.set(0, 1, 0), t1);
            c.rest = true;
          }
        }
      }
      t1.copy(c.s).multiplyScalar(c.age >= c.life ? 0 : fade);
      if (!c.rest) t1.y *= 1 + c.v.length() * c.streak;
      this.chunks.setMatrixAt(i, tm.compose(c.p, c.q, t1));
    });
    if (dirty) this.chunks.instanceMatrix.needsUpdate = true;
  }
}
