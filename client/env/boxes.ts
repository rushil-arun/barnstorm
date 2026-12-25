/** Bevelled, box-mapped, instanced building pieces. One draw call per material; a piece dies by zeroing its size. */
import * as THREE from 'three';
import type { Assets } from '../api.ts';
import { BARN, HOUSE, type Mat, SILO } from '../../shared/map.ts';
import { type Quat, type V3, qRot } from '../../shared/math.ts';
import { DETAIL } from './surfaces.ts';

/** Unit box as 6 faces + 12 chamfers + 8 corners. position = corner sign, aOwn = axes that are NOT inset by the bevel, aUvN = uv projection axis. */
const base = (() => {
  const pos: number[] = [],
    own: number[] = [],
    nor: number[] = [],
    uvn: number[] = [],
    idx: number[] = [];
  const vert = (s: number[], ax: number, uvAxis: number) => {
    pos.push(...s);
    own.push(+(ax === 0), +(ax === 1), +(ax === 2));
    nor.push(ax === 0 ? s[0] : 0, ax === 1 ? s[1] : 0, ax === 2 ? s[2] : 0);
    uvn.push(uvAxis);
    return pos.length / 3 - 1;
  };
  const tri = (a: number, b: number, c: number) => {
    // orient outwards
    const P = (i: number) =>
        new THREE.Vector3(
          pos[i * 3] * (1 + own[i * 3] * 0.2),
          pos[i * 3 + 1] * (1 + own[i * 3 + 1] * 0.2),
          pos[i * 3 + 2] * (1 + own[i * 3 + 2] * 0.2),
        ),
      A = P(a),
      n = P(b).sub(A).cross(P(c).sub(A));
    if (n.dot(A) > 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  };
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1]) {
      const b = (a + 1) % 3,
        c = (a + 2) % 3,
        v = [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ].map(([x, y]) => {
          const q = [0, 0, 0];
          q[a] = s;
          q[b] = x;
          q[c] = y;
          return vert(q, a, a);
        });
      tri(v[0], v[1], v[2]);
      tri(v[0], v[2], v[3]);
    }
  for (let a = 0; a < 3; a++)
    for (const s of [-1, 1])
      for (const t of [-1, 1]) {
        const b = (a + 1) % 3,
          c = (a + 2) % 3,
          m = (e: number) => {
            const q = [0, 0, 0];
            q[a] = e;
            q[b] = s;
            q[c] = t;
            return q;
          };
        const v = [vert(m(-1), b, b), vert(m(1), b, b), vert(m(1), c, b), vert(m(-1), c, b)];
        tri(v[0], v[1], v[2]);
        tri(v[0], v[2], v[3]);
      }
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      for (const z of [-1, 1]) tri(vert([x, y, z], 0, 0), vert([x, y, z], 1, 0), vert([x, y, z], 2, 0));
  return {
    pos: new Float32Array(pos),
    own: new Float32Array(own),
    nor: new Float32Array(nor),
    uvn: new Float32Array(uvn),
    idx: new Uint16Array(idx),
  };
})();

export class BoxBatch {
  mesh: THREE.Mesh;
  count = 0;
  cap: number;
  pos: Float32Array;
  quat: Float32Array;
  half: Float32Array;
  uv: Float32Array;
  attrs: THREE.InstancedBufferAttribute[];
  geo: THREE.InstancedBufferGeometry;
  constructor(cap: number, mat: THREE.Material, dynamic = false) {
    this.cap = cap;
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(base.pos, 3));
    g.setAttribute('aOwn', new THREE.BufferAttribute(base.own, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(base.nor, 3));
    g.setAttribute('aUvN', new THREE.BufferAttribute(base.uvn, 1));
    g.setIndex(new THREE.BufferAttribute(base.idx, 1));
    const A = (n: string, k: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * k), k);
      a.setUsage(dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage);
      g.setAttribute(n, a);
      return a;
    };
    this.attrs = [A('iPos', 3), A('iQuat', 4), A('iHalf', 4), A('iUv', 4)]; // iHalf.w = grain axis (+10 when it is a debris splinter), iUv.w = seed
    [this.pos, this.quat, this.half, this.uv] = this.attrs.map(a => a.array as Float32Array);
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.customDepthMaterial = depthMat;
    // Shadows need only the six faces (the first 36 indices), not the bevels.
    this.mesh.onBeforeShadow = () => g.setDrawRange(0, 36);
    this.mesh.onAfterShadow = () => g.setDrawRange(0, Infinity);
  }
  set(i: number, p: V3, q: Quat, h: V3, grain: number, uv: V3, seed: number) {
    this.pos.set(p, i * 3);
    this.quat.set(q, i * 4);
    this.half.set(h, i * 4);
    this.half[i * 4 + 3] = grain;
    this.uv.set(uv, i * 4);
    this.uv[i * 4 + 3] = seed;
  }
  add(p: V3, q: Quat, h: V3, grain: number, uv: V3, seed: number) {
    const i = this.count++;
    if (i >= this.cap) throw new Error('BoxBatch full');
    this.set(i, p, q, h, grain, uv, seed);
    this.geo.instanceCount = this.count;
    return i;
  }
  touch() {
    for (const a of this.attrs) a.needsUpdate = true;
  }
}
/** Added to a piece's seed (which is below 1) to ask for special treatment in the shaders. */
export const FLAG = {
  /** Cut the top along the underside of the house or barn roof: wall cells are boxes, gables are not. */
  houseRoof: 8,
  barnRoof: 16,
  /** Thin plaster over brick: where it has fallen off there is nothing, and the brick shows. */
  skin: 24,
};
const f = (n: number) => n.toFixed(3);
const slope = (b: { eave: number; ridge: number }, half: number) => f((b.ridge - b.eave) / half);
const VERT_PARS = /* glsl */ `
attribute vec3 aOwn; attribute float aUvN; attribute vec3 iPos; attribute vec4 iQuat; attribute vec4 iHalf; attribute vec4 iUv; uniform float uBevel, uSeal;
vec3 qrot(vec4 q, vec3 v){ return v + 2.0*cross(q.xyz, cross(q.xyz, v) + q.w*v); }
vec3 boxLocal(){
  vec3 h = iHalf.xyz; float mn = min(h.x,min(h.y,h.z)), b = min(uBevel, 0.35*mn);
  h += step(mn*1.01, h)*max(min(b, .004), uSeal); // neighbours overlap inside each other's bevel, so no light shows through seams
  vec3 p = position*h - position*b*(1.0-aOwn);
  if (iHalf.w > 5.0) { // splinter: taper and skew one end along the grain
    float g = iHalf.w-10.0; vec3 ax = g<0.5?vec3(1,0,0):g<1.5?vec3(0,1,0):vec3(0,0,1); float t = dot(position,ax)*0.5+0.5, r = fract(iUv.w*7.13);
    vec3 side = 1.0-ax; p = p*ax*mix(1.0, 0.55+0.45*step(0.0,position.x+position.y+position.z), t) + p*side*mix(1.0, 0.18+0.4*r, t) + side*h*t*(r-0.5)*0.8;
  }
  return p;
}
vec3 boxWorld(vec3 l){
  vec3 p = qrot(iQuat, l) + iPos; float k = floor(iUv.w/8.0);
  if (k == 1.0) p.y = min(p.y, ${f(HOUSE.ridge + 0.02)} - abs(p.z - ${f(HOUSE.z)})*${slope(HOUSE, HOUSE.l / 2)});
  if (k == 2.0) p.y = min(p.y, ${f(BARN.ridge + 0.02)} - abs(p.x - ${f(BARN.x)})*${slope(BARN, BARN.w / 2)});
  return p;
}`;
export interface Look {
  tile: number;
  tint?: THREE.ColorRepresentation;
  paint?: THREE.ColorRepresentation;
  wear?: number;
  vary?: number;
  bevel?: number;
  rough?: number;
  metal?: number;
  normal?: number;
  grime?: number;
  glass?: boolean;
  /** Centre of a building painted on the outside only. */
  outside?: [number, number];
  /** Extra surface detail, spliced in after the shared weathering. */
  detail?: 'house' | 'silo';
}
export const depthMat = (() => {
  const m = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = s => {
    s.uniforms.uBevel = { value: 0 };
    s.uniforms.uSeal = { value: 0.02 }; // casters overlap a little more, against light leaking at joints
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_PARS)
      .replace(
        '#include <begin_vertex>',
        'vec3 transformed = boxWorld(boxLocal()); if (transformed.y < .05) transformed.y -= .4;',
      );
  };
  return m;
})();
export function boxMaterial(
  set: { map: THREE.Texture; normalMap: THREE.Texture; arm: THREE.Texture },
  L: Look,
): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.arm,
    metalnessMap: L.metal === undefined ? null : set.arm,
    aoMap: set.arm,
    roughness: L.rough ?? 1,
    metalness: L.metal ?? 0,
  });
  m.normalScale.setScalar(L.normal ?? 1);
  if (L.glass) {
    m.transparent = true;
    m.opacity = 0.28;
    m.roughnessMap = m.aoMap = m.normalMap = null;
    m.roughness = 0.06;
    m.envMapIntensity = 1.6;
    m.depthWrite = false;
  }
  const uni = {
    uBevel: { value: L.bevel ?? 0.006 },
    uSeal: { value: 0 },
    uTile: { value: 1 / L.tile },
    uTint: { value: new THREE.Color(L.tint ?? '#fff') },
    uPaint: { value: new THREE.Color(L.paint ?? '#000') },
    uWear: { value: L.wear ?? 0 },
    uVary: { value: L.vary ?? 0.16 },
    uGrime: { value: L.grime ?? 0.6 },
  };
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, uni);
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\n' +
          VERT_PARS +
          '\nuniform float uTile; varying vec3 vWp; varying vec4 vInst; varying vec2 vBoxUv; varying vec3 vWn;',
      )
      .replace(
        '#include <uv_vertex>',
        /* glsl */ `
        vec3 bl = boxLocal(), bc = (bl + iUv.xyz) * uTile; float gr = iHalf.w > 5.0 ? iHalf.w - 10.0 : iHalf.w; vec2 bu;
        if (aUvN < 0.5) bu = gr > 1.5 ? bc.yz : bc.zy; else if (aUvN < 1.5) bu = gr < 0.5 ? bc.zx : bc.xz; else bu = gr < 0.5 ? bc.yx : bc.xy;
        vBoxUv = bu; vMapUv = bu;
        #ifdef USE_NORMALMAP
          vNormalMapUv = bu;
        #endif
        #ifdef USE_ROUGHNESSMAP
          vRoughnessMapUv = bu;
        #endif
        #ifdef USE_METALNESSMAP
          vMetalnessMapUv = bu;
        #endif
        #ifdef USE_AOMAP
          vAoMapUv = bu;
        #endif`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        'vec3 objectNormal = qrot(iQuat, normal); vWn = objectNormal;' +
          // The silo is built from flat staves but shaded as the round tower it stands for.
          (L.detail === 'silo'
            ? `{ vec2 rd = (qrot(iQuat, boxLocal()) + iPos).xz - vec2(${f(SILO.x)}, ${f(SILO.z)}); if (dot(rd, rd) < 16.0 && abs(normal.z) > .5) objectNormal = normalize(vec3(rd.x, 0.0, rd.y))*sign(normal.z); }`
            : ''),
      )
      .replace(
        '#include <begin_vertex>',
        'vec3 transformed = boxWorld(bl); if (transformed.y < .008) transformed.y -= .04; vWp = transformed; vInst = vec4(iUv.w, iHalf.w, 0.0, 0.0);',
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vWp; varying vec4 vInst; varying vec2 vBoxUv; varying vec3 vWn; uniform vec3 uTint, uPaint; uniform float uWear, uVary, uGrime; float gWet;',
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        {
          float r = fract(vInst.x*13.7), r2 = fract(vInst.x*57.3); vec3 nw = normalize(vWn);
          vec2 wuv = abs(nw.y) > 0.6 ? vWp.xz : vec2(vWp.x*abs(nw.z)+vWp.z*abs(nw.x) + 7.0*nw.x, vWp.y);
          vec4 n1 = texture2D(uNoise, wuv*0.11), n2 = texture2D(uNoise, wuv*0.9 + r), streak = texture2D(uNoise, vec2(wuv.x*1.3, wuv.y*0.05));
          float lum = dot(diffuseColor.rgb, vec3(.3,.55,.15));
          diffuseColor.rgb *= uTint * (1.0 + uVary*(r*2.0-1.0)) * mix(vec3(1.0), vec3(1.06,1.0,.92), r2*uVary*3.0);
          gWet = 0.0;
          if (uWear > 0.0) {
            vec2 along = vInst.y > .5 && vInst.y < 1.5 ? vec2(1.0, .16) : vec2(1.0, .3); // paint lifts in long flakes that follow the grain
            vec4 fl = texture2D(uNoise, vBoxUv*along*1.9 + r*3.0), fs = texture2D(uNoise, vBoxUv*along*7.0 + r2);
            float wear = fl.r*0.34 + fs.g*0.24 + n1.g*0.42 + (0.5-smoothstep(0.02,0.25,lum))*0.35 + r*0.12 + 0.14*smoothstep(1.4,0.0,vWp.y);
            float p = 1.0 - smoothstep(uWear-0.022, uWear+0.022, wear); if (vInst.y > 5.0) p *= step(0.45, abs(nw.x)+0.0);
            ${L.outside ? `p *= step(0.0, dot(nw.xz, vWp.xz-vec2(${L.outside.map(v => v.toFixed(1)).join()})));` : ''}
            vec3 pc = uPaint * (0.55 + 1.9*lum) * (0.82+0.36*n1.b) * (1.0+uVary*(r2-0.5));
            diffuseColor.rgb = mix(diffuseColor.rgb, pc, p*0.94); gWet = 0.04*p;
          }
          float low = smoothstep(1.1, 0.0, vWp.y + (n2.g-0.5)*0.9);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(.62,.52,.40), uGrime*low);
          diffuseColor.rgb *= 1.0 - uGrime*0.38*smoothstep(0.52,0.78,streak.r)*(1.0-abs(nw.y)) - uGrime*0.22*smoothstep(.45,.8,n1.r);
          ${L.glass ? 'float dirt = smoothstep(.4,.75,n2.b*.6+n1.a*.4); diffuseColor.rgb = mix(vec3(.02,.025,.02), vec3(.32,.28,.2), dirt); diffuseColor.a = mix(.16,.62,dirt);' : ''}
          ${L.detail ? DETAIL[L.detail] : ''}
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + gWet, 0.05, 1.0);',
      );
  };
  // Look-dependent shader text is invisible to the default key, which only sees the callback's source.
  m.customProgramCacheKey = () => `box${L.glass}${L.outside}${L.detail}`;
  return m;
}

export const LOOKS: Record<Exclude<Mat, 'invisible'>, [string, Look]> = {
  barnboard: [
    'weathered_planks',
    { tile: 1.6, paint: '#5c241b', wear: 0.69, outside: [BARN.x, BARN.z], tint: '#d8c9b4', vary: 0.2 },
  ],
  siding: ['weathered_planks', { tile: 1.5, paint: '#c9c0ae', wear: 0.74, tint: '#d8ccb8', vary: 0.1, grime: 0.7 }],
  beam: ['brown_planks_03', { tile: 1.7, tint: '#c8a27c', vary: 0.2, bevel: 0.014 }],
  floor: ['old_wood_floor', { tile: 1.7, tint: '#dcbf9c', vary: 0.22 }],
  brick: ['red_brick_03', { tile: 1.15, vary: 0.05, bevel: 0.003, tint: '#f2dccb' }],
  plaster: ['white_plaster_02', { tile: 2.2, tint: '#e8dcc6', vary: 0.03, bevel: 0.002, grime: 0.15, detail: 'house' }],
  metalroof: [
    'worn_corrugated_iron',
    { tile: 1.9, metal: 0.55, rough: 0.95, tint: '#b8a596', vary: 0.12, bevel: 0.004 },
  ],
  iron: ['corrugated_iron_02', { tile: 1.5, metal: 0.6, rough: 0.95, tint: '#cbbba6', vary: 0.14, bevel: 0.004 }],
  shingle: ['grey_roof_tiles_02', { tile: 2.0, tint: '#a8927e', vary: 0.12, bevel: 0.004 }],
  concrete: [
    'concrete_floor_worn_001',
    { tile: 2.6, tint: '#ffeeda', vary: 0.03, bevel: 0.02, grime: 0.45, detail: 'silo' },
  ],
  stone: ['stone_wall', { tile: 1.7, tint: '#b9b0a4', vary: 0.05, bevel: 0.015 }],
  glass: ['white_plaster_02', { tile: 3, glass: true }],
  fence: ['weathered_planks', { tile: 1.6, tint: '#bfae98', vary: 0.25, bevel: 0.008 }],
  car: ['white_plaster_02', { tile: 3 }],
} as never;
/** Texture grain direction in the piece's local axes: 0/1/2 = x/y/z runs along the texture's V. */
export function grainOf(mat: Mat, h: V3, q: Quat): number {
  const long = h[0] >= h[1] && h[0] >= h[2] ? 0 : h[1] >= h[2] ? 1 : 2;
  if (mat === 'beam' || mat === 'fence') return long;
  if (mat === 'siding') return h[0] > h[2] ? 0 : 2;
  if (mat === 'floor') return q[3] < 0.9999 ? 0 : 0; // old_wood_floor runs along U, so planks run along z
  if (mat === 'metalroof' || mat === 'shingle') return Math.abs(q[2]) > 0.01 ? 0 : 2; // down the slope
  if (mat === 'iron' && h[1] < 0.06) return 0;
  return 1;
}
export const uvOffset = (p: V3, q: Quat): V3 => qRot([-q[0], -q[1], -q[2], q[3]], p);
export const makeLooks = (a: Assets) =>
  Object.fromEntries(Object.entries(LOOKS).map(([k, [t, l]]) => [k, boxMaterial(a.tex(t), l)])) as unknown as Record<
    Mat,
    THREE.MeshStandardMaterial
  >;
