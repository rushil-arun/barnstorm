/** Shader pieces shared by blades and scanned plants: wind and back-lit translucency. */
import * as THREE from 'three';

export const TRANS = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
{ vec3 Ls = directionalLights[0].direction; float back = pow(saturate(dot(geometryViewDir, -Ls)), 4.0)*1.6 + 0.30; reflectedLight.directDiffuse += envSunVis * directionalLights[0].color * back * uTrans * material.diffuseColor * RECIPROCAL_PI * (1.0-0.6*saturate(dot(geometryNormal,Ls))); }
#endif
`;
export const WIND = /* glsl */ `
vec3 windAt(vec2 p){ vec2 q = p*.012 - uTime*vec2(.022,.03); float g = texture2D(uNoise,q).r, f = texture2D(uNoise,p*.09-uTime*vec2(.09,.05)).g-.5; return vec3((g-.32)*vec2(.55,.85)+f*.35, g); }
`;
export interface PlantLook {
  trans: number;
  sway: number;
  tint: string;
  up: number;
}
/** Adds sway and translucency to a scanned plant material. `up` bends normals skyward so cards do not read as cards. */
export function plantMaterial(src: THREE.MeshStandardMaterial, L: PlantLook): THREE.MeshStandardMaterial {
  const m = src.clone();
  m.color.set(L.tint);
  m.side = THREE.DoubleSide;
  m.metalness = 0;
  m.metalnessMap = null;
  m.envMapIntensity = 0.7;
  if (m.alphaTest > 0) {
    m.alphaTest = 0.35;
    m.alphaToCoverage = true;
    m.transparent = false;
  }
  m.onBeforeCompile = s => {
    s.uniforms.uTrans = { value: L.trans };
    s.uniforms.uSway = { value: L.sway };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise; uniform float uTime, uSway;' + WIND)
      .replace(
        '#include <project_vertex>',
        /* glsl */ `vec4 mvPosition = vec4(transformed,1.0); vec3 ro = vec3(0.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix*mvPosition; ro = instanceMatrix[3].xyz;
        #endif
        { vec3 w = windAt(mvPosition.xz); float hh = max(0.0, mvPosition.y-ro.y); mvPosition.xz += w.xy*uSway*hh*hh/(hh+2.0); }
        transformed = mvPosition.xyz; mvPosition = modelViewMatrix*mvPosition; gl_Position = projectionMatrix*mvPosition;`,
      )
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = modelMatrix*vec4(transformed,1.0);');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTrans;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>\nnormal = normalize(mix(normal, (viewMatrix*vec4(0.0,1.0,0.0,0.0)).xyz, ${L.up.toFixed(2)}));`,
      )
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + TRANS);
  };
  m.customProgramCacheKey = () => 'plant' + L.up;
  return m;
}
