/** Grass blades: three toroidal layers that follow the camera, placed, bent and coloured entirely in the vertex shader. */
import * as THREE from 'three';
import { rng } from '../../shared/math.ts';
import { type Ground, MASK } from './ground.ts';
import { TRANS, WIND } from './plants.ts';

interface Layer {
  tile: number;
  n: number;
  segs: number;
  width: number;
  inner: number;
  outer: number;
  tall: number;
}
const LAYERS: Layer[] = [
  { tile: 15, n: 44000, segs: 4, width: 0.0042, inner: 0, outer: 7.5, tall: 1 },
  { tile: 38, n: 74000, segs: 3, width: 0.0075, inner: 5.5, outer: 19, tall: 1 },
  { tile: 110, n: 84000, segs: 2, width: 0.021, inner: 15, outer: 55, tall: 1.15 },
];
function bladeGeometry(L: Layer, R: () => number): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry(),
    p: number[] = [],
    ix: number[] = [];
  for (let i = 0; i <= L.segs; i++) {
    const t = i / L.segs;
    if (i < L.segs) p.push(-1, t, 0, 1, t, 0);
    else p.push(0, 1, 0);
  }
  for (let i = 0; i < L.segs; i++) {
    const a = i * 2;
    if (i < L.segs - 1) ix.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    else ix.push(a, a + 1, a + 2);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute(
      p.map((_, i) => +(i % 3 === 1)),
      3,
    ),
  );
  g.setIndex(ix);
  const o = new Float32Array(L.n * 4),
    clump = Array.from({ length: Math.ceil(L.n / 9) }, () => [R() * L.tile, R() * L.tile]);
  for (let i = 0; i < L.n; i++) {
    const c = clump[i % clump.length],
      cl = 0.1 + 0.22 * R(),
      a = R() * 6.283,
      loose = i % 3 === 0;
    o.set(
      [
        loose ? R() * L.tile : (c[0] + Math.cos(a) * cl + L.tile) % L.tile,
        loose ? R() * L.tile : (c[1] + Math.sin(a) * cl + L.tile) % L.tile,
        R(),
        R(),
      ],
      i * 4,
    );
  }
  g.setAttribute('aO', new THREE.InstancedBufferAttribute(o, 4));
  g.instanceCount = L.n;
  return g;
}
function bladeMaterial(L: Layer, ground: Ground): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, {
      uMask: { value: ground.mask },
      uHt: { value: ground.heightTex },
      uTrans: { value: 1.35 },
      uL: { value: new THREE.Vector4(L.tile, L.width, L.inner, L.outer) },
      uTall: { value: L.tall },
    });
    s.vertexShader = s.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 aO; uniform sampler2D uMask,uHt,uNoise; uniform vec4 uL; uniform float uTime,uTall; varying vec3 vCol; varying float vT;' +
          WIND,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        vec2 cam = cameraPosition.xz; vec2 g = aO.xy + floor((cam - aO.xy)/uL.x + .5)*uL.x; float dc = distance(g, cam); vec3 fwd = -vec3(viewMatrix[0][2],viewMatrix[1][2],viewMatrix[2][2]);
        vec4 k = texture2D(uMask, vec2(g.x/${MASK.x * 2}.0+.5, g.y/${MASK.z * 2}.0+.5)); vec2 e = abs(g)-vec2(${MASK.x - 2}.0,${MASK.z - 2}.0); if (max(e.x,e.y) > 0.0) k = vec4(0.0,0.0,1.0,0.0);
        float outy = smoothstep(0.0,1.5,max(abs(g.x)-37.8, abs(g.y)-31.8));
        vec4 n = texture2D(uNoise, g*.05), n2 = texture2D(uNoise, g*.011);
        float keep = step(aO.w*.96+.02, k.b*(.62+.6*n.r)) * smoothstep(uL.w, uL.w*.72, dc + aO.z*uL.w*.18) * smoothstep(uL.z*.7, uL.z, dc + aO.z*uL.z*.25 + .001);
        if (dot(vec3(g.x,0.0,g.y)-vec3(cam.x,0.0,cam.y), fwd) < -1.5 && fwd.y > -.75) keep = 0.0;
        float hB = mix(.13+.16*n.g+.07*aO.z, (.30+.45*n.g+.25*aO.z)*uTall, outy)*(.72+.5*k.b); hB *= 1.0+.35*smoothstep(.93,1.0,aO.z);
        float t = position.y, a = aO.z*44.0; vec2 dir = vec2(cos(a),sin(a)); vec3 w = windAt(g);
        vec2 lean = (vec2(cos(a*3.1),sin(a*3.1))*(.25+.55*aO.w) + w.xy*.9)*hB; float wd = uL.y*(.7+.6*aO.w)*(1.0-t*t*.75)*step(.001,keep)*mix(1.0,1.5,outy);
        vec3 transformed = vec3(g.x,0.0,g.y) + vec3(dir.x*wd*position.x + lean.x*t*t, hB*t*(1.0-.18*dot(lean,lean)/(hB*hB+.001)*t), dir.y*wd*position.x + lean.y*t*t);
        transformed.y += texture2D(uHt, g/400.0+.5).r - .015; if (keep < .01) transformed = vec3(0.0,-50.0,0.0);
        float dry = smoothstep(.42,.72,n2.b*.6+aO.w*.42); vec3 lush = mix(vec3(.060,.098,.014), vec3(.118,.150,.026), aO.z), straw = mix(vec3(.30,.225,.085), vec3(.22,.185,.06), aO.w);
        vCol = mix(lush, straw, dry*.62 + outy*.16) * mix(.30, 1.18, t) * (.75+.5*n2.r); vT = t;`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        'vec3 objectNormal; { float a = aO.z*44.0; objectNormal = normalize(vec3(-sin(a)*.55, 1.0, cos(a)*.55)); }',
      );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCol; varying float vT; uniform float uTrans;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vCol;')
      .replace(
        '#include <normal_fragment_begin>',
        'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;',
      )
      .replace(
        '#include <lights_fragment_end>',
        '#include <lights_fragment_end>\n' + TRANS + 'reflectedLight.indirectDiffuse *= mix(.45,1.1,vT);',
      );
  };
  return m;
}
export function createGrass(ground: Ground): { group: THREE.Group; setDensity(k: number): void } {
  const group = new THREE.Group(),
    R = rng(77);
  const geos = LAYERS.map(L => {
    const g = bladeGeometry(L, R),
      mesh = new THREE.Mesh(g, bladeMaterial(L, ground));
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    group.add(mesh);
    return g;
  });
  return { group, setDensity: k => geos.forEach((g, i) => (g.instanceCount = Math.floor(LAYERS[i].n * k))) };
}
