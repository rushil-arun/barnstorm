/** Frame pipeline: MSAA world + first-person layer -> ambient occlusion -> haze and light shafts -> bloom -> film grade. */
import * as THREE from 'three';
import { N8AOPostPass } from 'n8ao';
import { BloomEffect, Effect, EffectComposer, EffectPass, Pass, BlendFunction } from 'postprocessing';
import { BARN, HOUSE } from '../../shared/map.ts';
import { SKY_GLSL, U } from './lighting.ts';

class WorldPass extends Pass {
  private draw: (r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) => void;
  constructor(draw: (r: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) => void) {
    super('WorldPass');
    this.needsSwap = false;
    this.draw = draw;
  }
  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget | null): void {
    if (input) this.draw(r, input);
  }
}
export interface ShadowInput {
  near: THREE.DirectionalLight;
  far: THREE.DirectionalLight;
  sun: THREE.Color;
}
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }';
/** Half-resolution march through the shadow maps for shafts, then a depth-aware composite with analytic height haze. */
class HazePass extends Pass {
  private camera2: THREE.PerspectiveCamera;
  private sh: ShadowInput;
  private rt: THREE.WebGLRenderTarget;
  private march: THREE.ShaderMaterial;
  private comp: THREE.ShaderMaterial;
  steps = 16;
  constructor(camera: THREE.PerspectiveCamera, sh: ShadowInput, blur: THREE.Texture) {
    super('HazePass');
    this.needsDepthTexture = true;
    this.camera2 = camera;
    this.sh = sh;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    const cam = {
      uDepth: { value: null },
      uInvProj: { value: camera.projectionMatrixInverse },
      uCamWorld: { value: camera.matrixWorld },
      uSunW: U.uSunW,
    };
    this.march = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      vertexShader: VERT,
      defines: { STEPS: 16 },
      uniforms: {
        ...cam,
        uEnvVol: U.uEnvVol,
        uEnvMin: U.uEnvMin,
        uEnvInv: U.uEnvInv,
        uNoise: U.uNoise,
        uTime: U.uTime,
        uN: { value: null },
        uF: { value: null },
        uNm: { value: sh.near.shadow.matrix },
        uFm: { value: sh.far.shadow.matrix },
        uSun: { value: sh.sun },
      },
      fragmentShader: /* glsl */ `
      precision highp sampler3D; precision highp sampler2DShadow; varying vec2 vUv; uniform sampler2D uDepth, uNoise; uniform sampler2DShadow uN, uF; uniform sampler3D uEnvVol; uniform vec3 uEnvMin, uEnvInv, uSunW, uSun; uniform mat4 uInvProj, uCamWorld, uNm, uFm; uniform float uTime;
      float lit(vec3 p){ vec3 a = (uNm*vec4(p,1.0)).xyz; if (all(greaterThan(a,vec3(.01))) && all(lessThan(a,vec3(.99)))) return texture(uN, vec3(a.xy,a.z-.0004)); a = (uFm*vec4(p,1.0)).xyz; if (all(greaterThan(a,vec3(0.0))) && all(lessThan(a,vec3(1.0)))) return texture(uF, vec3(a.xy,a.z-.0008)); return 1.0; }
      void main(){
        float d = texture2D(uDepth, vUv).r; vec4 v = uInvProj*vec4(vUv*2.0-1.0, d*2.0-1.0, 1.0); vec3 end = (uCamWorld*vec4(v.xyz/v.w,1.0)).xyz, ro = uCamWorld[3].xyz, rd = end-ro; float L = length(rd); rd /= L; float M = min(L, 46.0);
        float j = fract(52.9829189*fract(dot(gl_FragCoord.xy, vec2(.06711056,.00583715)))), acc = 0.0, dust = 0.0, prev = 0.0;
        for (int i=0;i<STEPS;i++){ float t = (float(i)+j)/float(STEPS); t = t*t*M; float dt = t-prev; prev = t; vec3 p = ro+rd*t;
          vec3 b = abs(p-vec3(${BARN.x}.0,3.6,${BARN.z}.0))-vec3(${(BARN.w / 2).toFixed(1)},4.2,${(BARN.l / 2).toFixed(1)}); float inside = smoothstep(.4,-.4,max(b.x,max(b.y,b.z)));
          vec3 hb = abs(p-vec3(${HOUSE.x}.0,3.4,${HOUSE.z}.0))-vec3(${(HOUSE.w / 2).toFixed(1)},4.0,${(HOUSE.l / 2).toFixed(1)}); inside = max(inside, .8*smoothstep(.2,-.2,max(hb.x,max(hb.y,hb.z))));
          float den = mix(.0045*exp(-max(p.y,0.0)*.13), .030*(.55+.9*texture2D(uNoise,p.xz*.045+p.y*.06+uTime*.004).r), inside); acc += lit(p)*den*dt; dust += den*dt; }
        float c = dot(rd,uSunW), g = .72, ph = (1.0-g*g)/pow(1.0+g*g-2.0*g*c,1.5)*.0796 + .035;
        gl_FragColor = vec4(uSun*acc*ph, L);
      }`,
    });
    this.comp = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      vertexShader: VERT,
      uniforms: {
        ...cam,
        tIn: { value: null },
        tFog: { value: this.rt.texture },
        uTexel: { value: new THREE.Vector2() },
        uBlur: { value: blur },
      },
      fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform sampler2D tIn, tFog, uDepth, uBlur; uniform vec2 uTexel; uniform mat4 uInvProj, uCamWorld; ${SKY_GLSL}
      void main(){
        vec3 col = texture2D(tIn, vUv).rgb; float d = texture2D(uDepth, vUv).r; vec4 v = uInvProj*vec4(vUv*2.0-1.0, d*2.0-1.0, 1.0); vec3 end = (uCamWorld*vec4(v.xyz/v.w,1.0)).xyz, ro = uCamWorld[3].xyz, rd = end-ro; float L = length(rd); rd /= L;
        vec3 shaft = vec3(0.0); float ws = 0.0; for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++){ vec4 s = texture2D(tFog, vUv+vec2(float(x),float(y))*1.3*uTexel); float w = exp(-abs(s.a-L)/(.05*L+.12))+1e-4; shaft += s.rgb*w; ws += w; } shaft /= ws;
        if (d < 1.0) { // height haze: thin over the yard, pooling in the low fields far away
          float k = .085, a = .0009, y0 = max(ro.y,0.0), od = a*L; float ry = abs(rd.y) < 1e-4 ? 1e-4 : rd.y; od += 0.0032*exp(-k*y0)*(1.0-exp(-clamp(k*ry*L,-20.0,20.0)))/(k*ry)*smoothstep(8.0,120.0,L);
          float T = exp(-od); vec3 h = normalize(vec3(rd.x, max(rd.y,.035), rd.z)); vec2 uv = vec2(atan(h.z,h.x)*.15915494+.5, asin(h.y)*.31830989+.5); vec3 air = texture2D(uBlur, uv).rgb;
          col = col*T + air*(1.0-T);
        }
        gl_FragColor = vec4(col+shaft, 1.0);
      }`,
    });
  }
  setSteps(n: number) {
    this.steps = n;
    this.march.defines.STEPS = Math.max(1, n);
    this.march.needsUpdate = true;
  }
  override setDepthTexture(t: THREE.Texture): void {
    this.march.uniforms.uDepth.value = t;
    this.comp.uniforms.uDepth.value = t;
  }
  override setSize(w: number, h: number): void {
    const a = Math.max(1, w >> 1),
      b = Math.max(1, h >> 1);
    this.rt.setSize(a, b);
    this.comp.uniforms.uTexel.value.set(1 / a, 1 / b);
  }
  override render(
    r: THREE.WebGLRenderer,
    input: THREE.WebGLRenderTarget | null,
    output: THREE.WebGLRenderTarget | null,
  ): void {
    if (!input) return;
    const m = this.march.uniforms;
    m.uN.value = this.sh.near.shadow.map?.depthTexture ?? null;
    m.uF.value = this.sh.far.shadow.map?.depthTexture ?? null;
    m.uInvProj.value = this.comp.uniforms.uInvProj.value = this.camera2.projectionMatrixInverse;
    this.fullscreenMaterial = this.march;
    r.setRenderTarget(this.rt);
    if (this.steps > 0 && m.uN.value && m.uF.value) r.render(this.scene, this.camera);
    else r.clear();
    this.fullscreenMaterial = this.comp;
    this.comp.uniforms.tIn.value = input.texture;
    r.setRenderTarget(this.renderToScreen ? null : output);
    r.render(this.scene, this.camera);
  }
  override dispose(): void {
    this.rt.dispose();
    this.march.dispose();
    this.comp.dispose();
  }
}
/** AgX with a restrained golden-hour look, vignette, grain, and the hurt/flash/aim responses. */
class GradeEffect extends Effect {
  constructor() {
    super(
      'GradeEffect',
      /* glsl */ `
      uniform float uExposure, uHurt, uFlash, uAds, uSeed;
      vec3 agxCurve(vec3 x){ vec3 x2=x*x, x4=x2*x2; return 15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+.4298*x2+.1191*x-.00232; }
      vec3 agx(vec3 c){
        c = mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104)*c;
        c = clamp((log2(max(c,1e-10))+12.47393)/(4.026069+12.47393),0.0,1.0); c = agxCurve(c);
        float l = dot(c,vec3(.2126,.7152,.0722)); c = pow(max(c*vec3(1.035,1.0,.955),0.0),vec3(1.14)); l = dot(c,vec3(.2126,.7152,.0722)); c = l+1.18*(c-l);
        c = mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116)*c;
        return pow(max(c,0.0),vec3(2.2));
      }
      void mainImage(const in vec4 i, const in vec2 uv, out vec4 o){
        vec2 q = (uv-.5)*vec2(aspect,1.0); float r = dot(q,q); vec3 c = i.rgb*uExposure*(1.0+uFlash*2.5)*(1.0-.30*smoothstep(.12,1.05,r));
        c *= 1.0-uAds*.45*smoothstep(.10,.6,r); c = agx(c);
        float l = dot(c,vec3(.2126,.7152,.0722)); c = mix(c, vec3(l)*vec3(1.0,.30,.22), uHurt*.75*smoothstep(.06,.75,r)); c = mix(c, vec3(1.0,.96,.88), uFlash*uFlash*.55);
        float g = fract(sin(dot(uv+uSeed,vec2(12.9898,78.233)))*43758.5453)-.5; c += g*.018*(1.0-l)*(.25+l);
        o = vec4(max(c,0.0), 1.0);
      }`,
      {
        blendFunction: BlendFunction.SRC,
        uniforms: new Map<string, THREE.Uniform>([
          ['uExposure', new THREE.Uniform(0.8)],
          ['uHurt', new THREE.Uniform(0)],
          ['uFlash', new THREE.Uniform(0)],
          ['uAds', new THREE.Uniform(0)],
          ['uSeed', new THREE.Uniform(0)],
        ]),
      },
    );
  }
}
export interface PostQuality {
  msaa: number;
  ao: 'off' | 'half' | 'full';
  shafts: number;
  bloom: boolean;
}
export interface Post {
  render(dt: number): void;
  resize(w: number, h: number): void;
  quality(q: PostQuality): void;
  set(name: 'uExposure' | 'uHurt' | 'uFlash' | 'uAds', v: number): void;
  dispose(): void;
  /** For warming up: the passes, and the materials that draw straight to the screen. */
  passes: object[];
  final: () => THREE.Material[];
}
export function createPost(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  sh: ShadowInput,
  blur: THREE.Texture,
  draw: (r: THREE.WebGLRenderer, t: THREE.WebGLRenderTarget) => void,
): Post {
  const composer = new EffectComposer(renderer, {
    frameBufferType: THREE.HalfFloatType,
    multisampling: 4,
    stencilBuffer: false,
  });
  const ao = new N8AOPostPass(scene, camera),
    haze = new HazePass(camera, sh, blur),
    grade = new GradeEffect(),
    bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 9,
      luminanceSmoothing: 4,
      intensity: 0.55,
      radius: 0.72,
    });
  ao.autoDetectTransparency = false;
  Object.assign(ao.configuration, {
    aoRadius: 1.4,
    distanceFalloff: 0.6,
    intensity: 2.6,
    gammaCorrection: false,
    aoSamples: 8,
    denoiseSamples: 4,
    denoiseRadius: 10,
    denoiseIterations: 1,
  });
  ao.configuration.color = new THREE.Color(0.05, 0.028, 0.012);
  const fx = new EffectPass(camera, bloom, grade);
  for (const p of [new WorldPass(draw), ao, haze, fx]) composer.addPass(p);
  return {
    render: dt => {
      const u = grade.uniforms.get('uSeed');
      if (u) u.value = (u.value + 0.137) % 1;
      composer.render(dt);
    },
    resize: (w, h) => composer.setSize(w, h, false),
    quality(q) {
      composer.multisampling = q.msaa;
      ao.enabled = q.ao !== 'off';
      ao.configuration.halfRes = q.ao === 'half';
      haze.setSteps(q.shafts);
      bloom.blendMode.opacity.value = q.bloom ? 1 : 0;
    },
    set(n, v) {
      const u = grade.uniforms.get(n);
      if (u) u.value = v;
    },
    dispose: () => composer.dispose(),
    passes: [ao, haze, fx],
    final: () => [fx.fullscreenMaterial].filter(m => m instanceof THREE.Material),
  };
}
