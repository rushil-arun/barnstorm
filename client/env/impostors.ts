/** Distant trees: each scanned tree is photographed once at load and drawn as a camera-facing card. */
import * as THREE from 'three';
import { TRANS } from './plants.ts';

export interface Impostor {
  material: THREE.MeshLambertMaterial;
  /** Card width, height and lowest point in metres at scale 1. */
  size: [number, number, number];
}
export async function bakeImpostor(
  renderer: THREE.WebGLRenderer,
  tree: THREE.Object3D,
  tint: string,
  yaw = 0,
): Promise<Impostor> {
  tree.rotation.y = yaw;
  tree.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(tree),
    r = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z),
    h = box.max.y - box.min.y,
    scene = new THREE.Scene(),
    cam = new THREE.OrthographicCamera(-r, r, box.max.y, box.min.y, 0.1, r * 4 + 2);
  cam.position.set(0, 0, r * 2 + 1);
  const bark = new THREE.Color('#5a5046'),
    leaf = new THREE.Color(tint);
  tree.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const m = o.material as THREE.MeshStandardMaterial;
    o.material = new THREE.MeshBasicMaterial({
      map: m.map,
      alphaTest: m.alphaTest > 0 ? 0.3 : 0,
      side: THREE.DoubleSide,
      color: m.alphaTest > 0 ? leaf : bark,
    });
  });
  scene.add(tree);
  const rt = new THREE.WebGLRenderTarget(512, 512, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    type: THREE.HalfFloatType,
    samples: 4,
  });
  rt.texture.anisotropy = 4;
  const was = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  const ready = renderer.compileAsync(scene, cam);
  renderer.setRenderTarget(was);
  await ready;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0, 0);
  renderer.clear();
  renderer.render(scene, cam);
  renderer.setRenderTarget(was);
  const material = new THREE.MeshLambertMaterial({
    map: rt.texture,
    alphaTest: 0.3,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
  });
  material.onBeforeCompile = s => {
    s.uniforms.uTrans = { value: 0.55 };
    s.uniforms.uCrown = { value: new THREE.Vector4(r, box.min.y + h * 0.6, h * 0.5, 0) }; // uniforms, so all trees share one program
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vQ; varying vec3 vR, vTone;')
      .replace(
        '#include <project_vertex>',
        /* glsl */ `vec3 c0 = instanceMatrix[3].xyz; float sc = length(instanceMatrix[1].xyz), sx = length(instanceMatrix[0].xyz), flip = instanceMatrix[0][0] > 0.0 ? 1.0 : -1.0;
        vec2 to = normalize(cameraPosition.xz-c0.xz); vR = vec3(to.y,0.0,-to.x); vQ = position.xy; transformed = c0 + vR*position.x*flip*sx + vec3(0.0,position.y*sc,0.0); vQ.x *= flip; float tn = fract(c0.x*7.31+c0.z*3.77); vTone = mix(vec3(.62,.70,.62), vec3(1.25,1.05,.72), tn);
        vec4 mvPosition = viewMatrix*vec4(transformed,1.0); gl_Position = projectionMatrix*mvPosition;`,
      )
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(transformed,1.0);');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec2 vQ; varying vec3 vR, vTone; uniform float uTrans; uniform vec4 uCrown;',
      )
      // The baked colour is premultiplied by coverage at the edges.
      .replace(
        '#include <map_fragment>',
        'vec4 bk = texture2D(map, vMapUv); bk.rgb *= vTone; diffuseColor = vec4(bk.rgb/max(bk.a,.05), bk.a);',
      )
      .replace(
        '#include <normal_fragment_begin>',
        `vec2 e = vec2(vQ.x/uCrown.x, (vQ.y-uCrown.y)/uCrown.z); vec3 fw = cross(vR, vec3(0.0,1.0,0.0));
        vec3 wn = normalize(vR*e.x*1.1 + vec3(0.0,e.y*.8+.25,0.0) - fw*sqrt(max(.05,1.0-dot(e,e)))*-1.0); vec3 normal = normalize((viewMatrix*vec4(wn,0.0)).xyz); vec3 nonPerturbedNormal = normal;`,
      )
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + TRANS);
  };
  material.customProgramCacheKey = () => 'impostor';
  return { material, size: [r * 2, h, box.min.y] };
}
export function impostorMesh(I: Impostor, list: THREE.Matrix4[]): THREE.InstancedMesh {
  const [w, h, y] = I.size,
    g = new THREE.PlaneGeometry(w, h).translate(0, y + h / 2, 0),
    im = new THREE.InstancedMesh(g, I.material, list.length);
  list.forEach((m, i) => im.setMatrixAt(i, m));
  im.receiveShadow = true;
  im.computeBoundingSphere();
  return im;
}
