import * as THREE from 'three';
import type { Assets } from '../api.ts';
import { BARN } from '../../shared/map.ts';
import { ss } from './noise.ts';
import { MASK } from './paint.ts';

/** Broad, smooth land forms; anything finer reads as sand dunes. */
const swell = (x: number, z: number) =>
  Math.sin(x * 0.021 + 1.3) * Math.cos(z * 0.017 + 0.4) * 0.6 + Math.sin(x * 0.009 - z * 0.013 + 2) * 0.4;
/** Flat where the game is played, rolling fields beyond the fence. */
export function groundHeight(x: number, z: number): number {
  const d = Math.max(Math.abs(x) - 39, Math.abs(z) - 33, 0);
  if (d <= 0) return 0;
  return ss(0, 45, d) * (swell(x, z) * 2.6) + ss(110, 330, d) * (7 + 6 * swell(x * 0.4 + 90, z * 0.4));
}
export interface Ground {
  mesh: THREE.Mesh;
  mask: THREE.DataTexture;
  /** Everything the ground shader samples, for uploading ahead of the first frame. */
  textures: THREE.Texture[];
  heightTex: THREE.DataTexture;
  grassAt(x: number, z: number): number;
  pathAt(x: number, z: number): number;
}
/** Starts painting straight away; about half a second of work that the main thread never sees. */
export const startMask = (): Promise<Uint8Array<ArrayBuffer>> =>
  new Promise((ok, fail) => {
    const w = new Worker(new URL('./mask.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Uint8Array<ArrayBuffer>>) => {
      w.terminate();
      ok(e.data);
    };
    w.onerror = e => fail(new Error(`env: ground mask failed: ${e.message}`));
  });
export function createGround(assets: Assets, d: Uint8Array<ArrayBuffer>): Ground {
  const { nx, nz } = MASK;
  const mask = new THREE.DataTexture(d, nx, nz);
  mask.minFilter = THREE.LinearMipmapLinearFilter;
  mask.magFilter = THREE.LinearFilter;
  mask.generateMipmaps = true;
  mask.needsUpdate = true;
  const HN = 256,
    hd = new Uint16Array(HN * HN);
  for (let j = 0; j < HN; j++)
    for (let i = 0; i < HN; i++)
      hd[j * HN + i] = THREE.DataUtils.toHalfFloat(
        groundHeight(((i + 0.5) / HN - 0.5) * 400, ((j + 0.5) / HN - 0.5) * 400),
      );
  const heightTex = new THREE.DataTexture(hd, HN, HN, THREE.RedFormat, THREE.HalfFloatType);
  heightTex.minFilter = heightTex.magFilter = THREE.LinearFilter;
  heightTex.needsUpdate = true;
  // Fine near the yard, stretching out to the horizon.
  const N = 150,
    w = (t: number) => Math.sign(t) * (Math.abs(t) * 90 + Math.pow(Math.abs(t), 5) * 520),
    pos: number[] = [],
    idx: number[] = [];
  for (let j = 0; j <= N; j++)
    for (let i = 0; i <= N; i++) {
      const x = w((i / N) * 2 - 1),
        z = w((j / N) * 2 - 1);
      pos.push(x, groundHeight(x, z), z);
      if (i < N && j < N) {
        const a = j * (N + 1) + i;
        idx.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const G = assets.tex('leafy_grass'),
    D = assets.tex('rocky_trail'),
    M = assets.tex('brown_mud_leaves_01'),
    m = new THREE.MeshStandardMaterial({ roughness: 1 });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, {
      gD: { value: G.map },
      gN: { value: G.normalMap },
      gA: { value: G.arm },
      dD: { value: D.map },
      dN: { value: D.normalMap },
      dA: { value: D.arm },
      mD: { value: M.map },
      mN: { value: M.normalMap },
      uMask: { value: mask },
    });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp; varying vec3 vWn;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position; vWn = normal;');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vWp; varying vec3 vWn; uniform sampler2D gD,gN,gA,dD,dN,dA,mD,mN,uMask; vec3 gNorm; float gRough; float gAo, gSpec; vec3 gTint;',
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `{
        vec2 p = vec2(vWp.x, -vWp.z); vec4 k = texture2D(uMask, vec2(vWp.x/${MASK.x * 2}.0+.5, vWp.z/${MASK.z * 2}.0+.5));
        float outs = smoothstep(0.0,3.0,max(abs(vWp.x)-${MASK.x - 3}.0,abs(vWp.z)-${MASK.z - 3}.0)); k = mix(k, vec4(0.0,.25,1.0,0.0), outs);
        vec4 n1 = texture2D(uNoise, p*.021), n2 = texture2D(uNoise, p*.13), n3 = texture2D(uNoise, p*.0043);
        vec2 r = mat2(.8,.6,-.6,.8)*p;
        float bl = smoothstep(.35,.65,n2.r);
        vec3 g = mix(texture2D(gD,p/2.3).rgb, texture2D(gD,r/3.7).rgb, bl), ga = mix(texture2D(gA,p/2.3).rgb, texture2D(gA,r/3.7).rgb, bl), gn = mix(texture2D(gN,p/2.3).xyz, vec3(.5,.5,1.0), bl*.7)*2.0-1.0;
        vec3 t = mix(texture2D(dD,p/2.1).rgb, texture2D(dD,r/3.3).rgb, bl), ta = texture2D(dA,p/2.1).rgb, tn = mix(texture2D(dN,p/2.1).xyz, vec3(.5,.5,1.0), bl*.6)*2.0-1.0;
        vec3 mu = texture2D(mD,r/2.6).rgb, mn = texture2D(mN,r/2.6).xyz*2.0-1.0;
        g = g*vec3(.62,.74,.34)*(.7+.6*n1.g); g = mix(g, g*vec3(1.45,1.12,.62), smoothstep(.45,.75,n1.b)*.7);
        t *= vec3(.70,.60,.47)*(.75+.5*n1.r); mu *= vec3(.8,.75,.6);
        g = mix(vec3(.050,.058,.018)*(.7+.6*n1.g), g*.7, mix(1.0,.3,k.b)); // under standing grass only a dark thatch shows
        float hg = dot(g,vec3(.33))*1.2+ga.r*.3, ht = ta.r*.45+dot(t,vec3(.33))*.8;
        float wm = smoothstep(-.12,.12,k.g*1.3-.65+(n2.g-.5)*.9); vec3 c = mix(g,mu,wm); vec3 nn = mix(gn,mn,wm); float ro = mix(ga.g,.92,wm), ao = mix(ga.r,.9,wm);
        float wd = smoothstep(-.10,.14,k.r*1.5-.72+(ht-hg)*.55+(n2.b-.5)*.35); c = mix(c,t,wd); nn = mix(nn,tn,wd); ro = mix(ro,ta.g,wd); ao = mix(ao,ta.r,wd);
        float damp = smoothstep(.1,.9,k.a), pud = smoothstep(.60,.98,k.a+(.5-ht)*1.1+(n2.a-.5)*.5);
        c *= 1.0-.45*damp; ro = mix(ro, ro*.62, damp); nn = mix(nn, vec3(0.0,0.0,1.0), pud); ro = mix(ro,.05+.10*n3.g,pud); c = mix(c, vec3(.075,.054,.035)*(.7+.6*n1.b), pud);
        float dist = length(vViewPosition), rowf = smoothstep(.40,.60,texture2D(uNoise,p*.0021+.3).b);
        vec3 fld = mix(vec3(.058,.074,.022), vec3(.118,.108,.044), rowf)*(.62+.75*n1.g)*(.8+.4*n2.r); // far fields take the colour of standing grass and stubble
        if (dist > 18.0) { vec2 tq = vec2(p.x*.8+p.y*.3, p.y*.8-p.x*.3); vec4 t1 = texture2D(uNoise, tq*.37), t2 = texture2D(uNoise, tq*1.9); fld *= mix(1.0, .35+1.3*(t1.r*.45+t2.g*.55), 1.0-smoothstep(90.0,220.0,dist)); fld = mix(fld, vec3(.17,.135,.055), smoothstep(.56,.74,t1.b*.5+t2.r*.5)*.55); } // tussocks and straw, for the view from the silo
        c = mix(c, fld, smoothstep(18.0,60.0,dist)*max(outs,k.b)*.9); c *= mix(1.0, .65+.7*n3.r, smoothstep(30.0,120.0,dist));
        gSpec = (1.0-.85*max(outs,k.b))*mix(.45,1.0,pud);
        vec2 qb = abs(vWp.xz-vec2(${BARN.x}.0,${BARN.z}.0))-vec2(${BARN.w / 2},${BARN.l / 2}); // trodden earth and straw inside the barn
        if (max(qb.x,qb.y) < 0.0) c *= mix(vec3(.50,.40,.29), vec3(.95,.74,.42), smoothstep(.52,.72,n2.b*.6+n1.g*.5));
         gTint = mix(vec3(1.0), vec3(.58,.52,.43), pud); // grass has no sheen at grazing angles; silty water dulls the sky
        diffuseColor.rgb = c; gRough = ro; gAo = ao; nn.xy *= 1.25*(1.0-smoothstep(25.0,90.0,dist)); gNorm = normalize(vec3(nn.x,nn.z,-nn.y)+vec3(vWn.x,0.0,vWn.z));
      }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix*vec4(gNorm,0.0)).xyz);')
      .replace(
        '#include <aomap_fragment>',
        'reflectedLight.indirectDiffuse *= gAo; reflectedLight.directSpecular *= gSpec; reflectedLight.indirectSpecular *= gSpec*gTint;\n#include <aomap_fragment>',
      );
  };
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = 40; // the dearest shader on screen: draw it last and let everything standing on it reject its pixels
  const look = (x: number, z: number, c: number) => {
    const i = Math.round(((x / MASK.x) * 0.5 + 0.5) * nx),
      j = Math.round(((z / MASK.z) * 0.5 + 0.5) * nz);
    return i < 0 || j < 0 || i >= nx || j >= nz ? (c === 2 ? 1 : 0) : d[(j * nx + i) * 4 + c] / 255;
  };
  return {
    mesh,
    mask,
    textures: [mask, heightTex, ...[G, D, M].flatMap(s => [s.map, s.normalMap, s.arm])],
    heightTex,
    grassAt: (x, z) => look(x, z, 2),
    pathAt: (x, z) => look(x, z, 0),
  };
}
