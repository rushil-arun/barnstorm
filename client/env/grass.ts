/** Grass blades: three toroidal layers that follow the camera, placed, bent and coloured entirely in the vertex shader. */
import * as THREE from 'three';
import { rng } from '../../shared/math.ts';
import { YARD, beyond } from '../../shared/constants.ts';
import type { Ground } from './ground.ts';
import { MASK } from './paint.ts';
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
/** tile = 2.5 x outer: cells wrap around the camera as units, so the tile must exceed the visible ring by one cell. */
const LAYERS: Layer[] = [
  { tile: 13.75, n: 66000, segs: 3, width: 0.0072, inner: 0, outer: 5.5, tall: 1 },
  { tile: 36, n: 100000, segs: 2, width: 0.0135, inner: 4, outer: 14.4, tall: 1 },
  { tile: 105, n: 94000, segs: 1, width: 0.034, inner: 11, outer: 42, tall: 1.15 },
  { tile: 290, n: 100000, segs: 1, width: 0.085, inner: 34, outer: 116, tall: 1.05 }, // fields beyond the fence
];
const CELLS = 5;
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
  const n = Math.floor(L.n / CELLS ** 2),
    c = L.tile / CELLS,
    o = new Float32Array(n * 4),
    clump = Array.from({ length: Math.ceil(n / 9) }, () => [R() * c, R() * c]);
  for (let i = 0; i < n; i++) {
    const [cx, cz] = clump[i % clump.length],
      r = 0.1 + 0.22 * R(),
      a = R() * 6.283,
      loose = i % 3 === 0;
    o.set(loose ? [R() * c, R() * c, R(), R()] : [cx + Math.cos(a) * r, cz + Math.sin(a) * r, R(), R()], i * 4);
  }
  g.setAttribute('aO', new THREE.InstancedBufferAttribute(o, 4));
  g.instanceCount = n;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(c / 2, 0.3, c / 2), c * 0.72 + 0.8);
  return g;
}
function bladeMaterial(L: Layer, ground: Ground): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, {
      uMask: { value: ground.mask },
      uHt: { value: ground.heightTex },
      uTrans: { value: 0.85 },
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
        vec2 cam = cameraPosition.xz; vec2 g = aO.xy + modelMatrix[3].xz; float dc = distance(g, cam);
        vec4 k = texture2D(uMask, vec2(g.x/${MASK.x * 2}.0+.5, g.y/${MASK.z * 2}.0+.5)); vec2 e = abs(g)-vec2(${MASK.x - 2}.0,${MASK.z - 2}.0); if (max(e.x,e.y) > 0.0) k = vec4(0.0,0.0,1.0,0.0);
        float outy = smoothstep(0.0,1.5,max(abs(g.x-${YARD.x}.0)-${YARD.hx}.0, abs(g.y)-${YARD.hz}.0)+.2);
        vec4 n = texture2D(uNoise, g*.05), n2 = texture2D(uNoise, g*.011);
        float keep = step(aO.w*.96+.02, k.b*(.62+.6*n.r)) * smoothstep(uL.w, uL.w*.72, dc + aO.z*uL.w*.18) * smoothstep(uL.z*.7, uL.z, dc + aO.z*uL.z*.25 + .001);
        if (uL.x > 200.0) keep *= step(.5, outy);
        float hB = mix(.13+.16*n.g+.07*aO.z, (.30+.45*n.g+.25*aO.z)*uTall, outy)*(.72+.5*k.b); hB *= 1.0+.35*smoothstep(.93,1.0,aO.z);
        float t = position.y, a = aO.z*44.0; vec2 dir = vec2(cos(a),sin(a)); vec3 w = windAt(g);
        vec2 lean = (vec2(cos(a*3.1),sin(a*3.1))*(.25+.55*aO.w) + w.xy*.9)*hB; float high = smoothstep(2.5, 9.0, cameraPosition.y); float wd = (1.0 + .6*high)*uL.y*(.7+.6*aO.w)*(1.0-t*t*.75)*step(.001,keep)*mix(1.0,1.5,outy);
        vec3 transformed = vec3(g.x,0.0,g.y) + vec3(dir.x*wd*position.x + lean.x*t*t, hB*t*(1.0-.18*dot(lean,lean)/(hB*hB+.001)*t), dir.y*wd*position.x + lean.y*t*t);
        transformed.y += texture2D(uHt, g/400.0+.5).r - .015; if (keep < .01) transformed = vec3(g.x,-50.0,g.y); transformed.xz -= modelMatrix[3].xz;
        float dry = smoothstep(.42,.72,n2.b*.6+aO.w*.42); vec3 lush = mix(vec3(.045,.072,.016), vec3(.086,.098,.032), aO.z), straw = mix(vec3(.25,.195,.085), vec3(.18,.155,.06), aO.w);
        vCol = mix(lush, straw, dry*.62 + outy*.16) * (uL.x > 200.0 ? mix(.6,.72,high) : 1.0) * mix(mix(.30,.5,high), 1.18, t) * (.75+.5*n2.r); vT = t;`,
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
export interface Grass {
  group: THREE.Group;
  setDensity(k: number): void;
  follow(cam: THREE.Vector3): void;
}
export function createGrass(ground: Ground): Grass {
  const group = new THREE.Group(),
    R = rng(77);
  const cells = LAYERS.flatMap(L => {
    const mat = bladeMaterial(L, ground),
      c = L.tile / CELLS,
      kinds = [bladeGeometry(L, R), bladeGeometry(L, R), bladeGeometry(L, R)];
    return Array.from({ length: CELLS ** 2 }, (_, i) => {
      const geo = kinds[(i * 7) % 3],
        mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      group.add(mesh);
      return { L, mesh, c, x: (i % CELLS) * c, z: Math.floor(i / CELLS) * c };
    });
  });
  return {
    group,
    setDensity(k) {
      for (const { L, mesh } of cells) mesh.geometry.instanceCount = Math.floor((L.n / CELLS ** 2) * k);
    },
    /** Wraps every cell to its nearest copy around the camera and drops those outside the layer's ring. */
    follow(cam) {
      for (const { L, mesh, c, x, z } of cells) {
        const X = x + Math.round((cam.x - x - c / 2) / L.tile) * L.tile,
          Z = z + Math.round((cam.z - z - c / 2) / L.tile) * L.tile,
          dx = Math.abs(cam.x - X - c / 2),
          dz = Math.abs(cam.z - Z - c / 2);
        mesh.visible =
          Math.hypot(Math.max(0, dx - c / 2), Math.max(0, dz - c / 2)) < L.outer &&
          Math.hypot(dx + c / 2, dz + c / 2) > L.inner * 0.7 &&
          (L.tile < 200 || beyond(X + c / 2, Z + c / 2) > -c / 2);
        mesh.position.set(X, 0, Z);
      }
    },
  };
}
