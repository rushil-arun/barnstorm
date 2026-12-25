/** Global lighting: patches three's shader chunks so EVERY lit material (buildings, props, players, first-person gun)
 *  gets the same two-cascade sun shadow and the same baked sky-visibility / sun-bounce volume. */
import * as THREE from 'three';
import type { V3 } from '../../shared/math.ts';

export const SUN_AZ: V3 = [0.5, 0, 1]; // horizontal direction towards the sun, chosen so light rakes through the barn
export const SUN_ELEV = (14 * Math.PI) / 180;
const PHOTO_ELEV = (8.04 * Math.PI) / 180,
  PHOTO_U = 0.59924;
export const sunDir = new THREE.Vector3(SUN_AZ[0], 0, SUN_AZ[2])
  .normalize()
  .multiplyScalar(Math.cos(SUN_ELEV))
  .setY(Math.sin(SUN_ELEV));

export const VOL = { min: [-40, 0, -34] as V3, cell: 0.4, n: [200, 30, 170] as V3 };
const volData = new Uint8Array(VOL.n[0] * VOL.n[1] * VOL.n[2] * 2);
for (let i = 0; i < volData.length; i += 2) volData[i] = 255;
export const volTex = new THREE.Data3DTexture(volData, VOL.n[0], VOL.n[1], VOL.n[2]);
volTex.format = THREE.RGFormat;
volTex.type = THREE.UnsignedByteType;
volTex.minFilter = volTex.magFilter = THREE.LinearFilter;
volTex.unpackAlignment = 1;
volTex.needsUpdate = true;

/** Tileable multi-octave value noise in four decorrelated channels. */
export const noiseTex = (() => {
  const N = 256,
    d = new Uint8Array(N * N * 4);
  let s = 99;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0) >>> 0) / 4294967296;
  for (let c = 0; c < 4; c++) {
    const f = new Float32Array(N * N);
    let tot = 0;
    for (let o = 0, per = 4 + c, a = 1; o < 6 && per <= 128; o++, per *= 2, a *= 0.55) {
      const g = Float32Array.from({ length: per * per }, rnd);
      tot += a;
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const u = (x / N) * per,
            v = (y / N) * per,
            i = u | 0,
            j = v | 0,
            fx = u - i,
            fy = v - j,
            sx = fx * fx * (3 - 2 * fx),
            sy = fy * fy * (3 - 2 * fy),
            i1 = (i + 1) % per,
            j1 = (j + 1) % per;
          f[y * N + x] +=
            a *
            ((g[j * per + i] * (1 - sx) + g[j * per + i1] * sx) * (1 - sy) +
              (g[j1 * per + i] * (1 - sx) + g[j1 * per + i1] * sx) * sy);
        }
    }
    for (let i = 0; i < N * N; i++) d[i * 4 + c] = Math.max(0, Math.min(255, ((f[i] / tot - 0.5) * 1.7 + 0.5) * 255));
  }
  const t = new THREE.DataTexture(d, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
})();

export const U = {
  uEnvVol: { value: volTex },
  uEnvMin: { value: new THREE.Vector3(...VOL.min) },
  uEnvInv: {
    value: new THREE.Vector3(1 / (VOL.n[0] * VOL.cell), 1 / (VOL.n[1] * VOL.cell), 1 / (VOL.n[2] * VOL.cell)),
  },
  uCamWorld: { value: new THREE.Matrix4() },
  uBounce: { value: new THREE.Color(2.3, 1.55, 0.85) },
  uNoise: { value: noiseTex },
  uTime: { value: 0 },
  uSunW: { value: sunDir },
  uViewSun: { value: 1 },
};
const DECL = /* glsl */ `
#ifndef ENV_DECL
#define ENV_DECL
precision highp sampler3D;
uniform sampler3D uEnvVol; uniform vec3 uEnvMin; uniform vec3 uEnvInv; uniform mat4 uCamWorld; uniform vec3 uBounce; uniform sampler2D uNoise; uniform float uTime; uniform vec3 uSunW; uniform float uViewSun;
float envSunVis = 1.0;
vec2 envVolume(vec3 wp){ vec3 u=(wp-uEnvMin)*uEnvInv; vec2 v=texture(uEnvVol,u).rg; vec3 e=smoothstep(vec3(0.0),vec3(.03),u)*smoothstep(vec3(0.0),vec3(.03),1.0-u); return mix(vec2(1.0,.35),v,e.x*e.z*smoothstep(0.0,.03,1.0-u.y)); }
#endif
`;
export const inject = (s: {
  uniforms: Record<string, THREE.IUniform>;
  fragmentShader: string;
  vertexShader: string;
}) => {
  Object.assign(s.uniforms, U);
  if (!s.fragmentShader.includes('ENV_DECL'))
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + DECL);
};
let patched = false;
export function patchThree() {
  if (patched) return;
  patched = true;
  // Every material's onBeforeCompile (own or default) also receives the environment uniforms.
  type M = THREE.Material & { _obc?: (s: never, r: never) => void };
  Object.defineProperty(THREE.Material.prototype, 'onBeforeCompile', {
    configurable: true,
    get(this: M) {
      const f = this._obc;
      return function (this: unknown, s: never, r: never) {
        inject(s);
        f?.call(this, s, r);
      };
    },
    set(this: M, f) {
      Object.defineProperty(this, '_obc', { value: f, writable: true, configurable: true });
    },
  });
  THREE.Material.prototype.customProgramCacheKey = function (this: M) {
    return 'env' + (this._obc ? this._obc.toString() : '');
  };
  const C = THREE.ShaderChunk as Record<string, string>;
  // --- one sun, two cascades, wide soft filter
  const pars = C.shadowmap_pars_fragment.match(/#if defined\( SHADOWMAP_TYPE_PCF \)\s+float getShadow\(/)?.[0] ?? '';
  if (!pars) console.error('env: three shadow chunk changed');
  C.shadowmap_pars_fragment = C.shadowmap_pars_fragment.replace(
    pars,
    /* glsl */ `
	#if defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS > 1
		float envTaps( sampler2DShadow m, vec3 c, float rad, float phi ) {
			float s = 0.0; for ( int i = 0; i < 10; i ++ ) s += texture( m, vec3( c.xy + vogelDiskSample( i, 10, phi ) * rad, c.z ) ); return s * 0.1;
		}
		float envSunShadow() {
			vec3 a = vDirectionalShadowCoord[ 0 ].xyz, b = vDirectionalShadowCoord[ 1 ].xyz; float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
			vec2 q = abs( a.xy * 2.0 - 1.0 ); float w = 1.0 - smoothstep( 0.86, 0.98, max( q.x, q.y ) ); if ( a.z >= 1.0 || a.z <= 0.0 ) w = 0.0;
			float s = 0.0;
			if ( w > 0.0 ) s += w * envTaps( directionalShadowMap[ 0 ], vec3( a.xy, a.z + directionalLightShadows[ 0 ].shadowBias ), directionalLightShadows[ 0 ].shadowRadius / directionalLightShadows[ 0 ].shadowMapSize.x, phi );
			if ( w < 1.0 ) { vec2 p = abs( b.xy * 2.0 - 1.0 ); s += ( 1.0 - w ) * ( max( p.x, p.y ) < 1.0 && b.z < 1.0 ? envTaps( directionalShadowMap[ 1 ], vec3( b.xy, b.z + directionalLightShadows[ 1 ].shadowBias ), directionalLightShadows[ 1 ].shadowRadius / directionalLightShadows[ 1 ].shadowMapSize.x, phi ) : 1.0 ); }
			return s;
		}
	#endif
	${pars}`,
  );
  const dirStart = C.lights_fragment_begin.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )'),
    dirEnd = C.lights_fragment_begin.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  const orig = C.lights_fragment_begin.slice(dirStart, dirEnd);
  C.lights_fragment_begin = C.lights_fragment_begin.replace(
    orig,
    /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( SHADOWMAP_TYPE_PCF )
	getDirectionalLightInfo( directionalLights[ 0 ], directLight );
	envSunVis = receiveShadow ? envSunShadow() : 1.0; directLight.color *= envSunVis;
	RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#else
	envSunVis = uViewSun;
${orig}
#endif
`,
  );
  C.aomap_fragment += /* glsl */ `
#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG )
	{
		vec3 eWp = ( uCamWorld * vec4( geometryPosition, 1.0 ) ).xyz, eN = mat3( uCamWorld ) * geometryNormal;
		vec2 eV = envVolume( eWp + eN * 0.45 ); float eS = min( 1.0, 0.08 + 1.1 * pow( eV.x, 0.72 ) ); // lifted so that people still read in the darkest corner
		reflectedLight.indirectDiffuse *= eS * mix( vec3( 1.3, 1.04, 0.76 ), vec3( 1.0 ), smoothstep( 0.0, 0.6, eV.x ) ); // light indoors has bounced off warm wood
		// Rooms have no dark lower hemisphere: walls and floor light ceilings and undersides too.
		reflectedLight.indirectDiffuse += material.diffuseColor * vec3( 1.0, 0.79, 0.56 ) * ( 1.0 - smoothstep( 0.0, 0.6, eV.x ) ) * ( 0.85 + 0.15 * eN.y ) * RECIPROCAL_PI;
		reflectedLight.indirectDiffuse += material.diffuseColor * uBounce * eV.y * ( 0.75 - 0.25 * eN.y ) * RECIPROCAL_PI;
		#if defined( STANDARD )
			reflectedLight.indirectSpecular *= smoothstep( 0.02, 0.75, eV.x );
		#endif
	}
#endif
`;
}

/** The sun-free, elevation-warped sky: the photo's sun sits at 8 degrees; it is stretched so that it appears at SUN_ELEV. */
export function processSky(hdr: THREE.DataTexture): {
  ibl: THREE.DataTexture;
  blur: THREE.DataTexture;
  shift: number;
} {
  const {
    width: w,
    height: h,
    data,
  } = hdr.image as { width: number; height: number; data: Float32Array | Uint16Array };
  const half = hdr.type === THREE.HalfFloatType,
    get = (i: number) => (half ? THREE.DataUtils.fromHalfFloat(data[i]) : data[i]);
  const D = Math.PI / 180,
    dE = SUN_ELEV - PHOTO_ELEV;
  const srcElev = (e: number) =>
    e <= 0 ? e : e < SUN_ELEV ? (e * PHOTO_ELEV) / SUN_ELEV : e - dE * (1 - (e - SUN_ELEV) / (90 * D - SUN_ELEV));
  const sunLon = Math.atan2(sunDir.z, sunDir.x); // three equirect: u = atan(z,x)/2pi + .5
  const shift = PHOTO_U - (sunLon / (2 * Math.PI) + 0.5);
  const make = (W: number, H: number, clip: number, box: number) => {
    const o = new Uint16Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      const e = (0.5 - (y + 0.5) / H) * Math.PI,
        sy = Math.max(0, Math.min(h - 1, (0.5 - srcElev(e) / Math.PI) * h - 0.5)); // y=0 is the zenith
      for (let x = 0; x < W; x++) {
        const sx = ((((x + 0.5) / W + shift + 2) % 1) * w - 0.5 + w) % w;
        const c = [0, 0, 0];
        let n = 0;
        for (let j = 0; j < box; j++)
          for (let i = 0; i < box; i++) {
            const fx = sx + ((i + 0.5) / box - 0.5) * (w / W),
              fy = sy + ((j + 0.5) / box - 0.5) * (h / H),
              x0 = Math.floor(fx),
              y0 = Math.floor(fy),
              tx = fx - x0,
              ty = fy - y0;
            for (let b = 0; b < 2; b++)
              for (let a = 0; a < 2; a++) {
                const wt = (a ? tx : 1 - tx) * (b ? ty : 1 - ty),
                  k = (Math.max(0, Math.min(h - 1, y0 + b)) * w + ((x0 + a + w) % w)) * 4;
                let r = get(k),
                  g = get(k + 1),
                  bl = get(k + 2);
                const m = Math.max(r, g, bl);
                if (m > clip) {
                  const q = clip / m;
                  r *= q;
                  g *= q;
                  bl *= q;
                }
                c[0] += r * wt;
                c[1] += g * wt;
                c[2] += bl * wt;
              }
            n++;
          }
        const O = ((H - 1 - y) * W + x) * 4;
        for (let k = 0; k < 3; k++) o[O + k] = THREE.DataUtils.toHalfFloat(c[k] / n);
        o[O + 3] = 15360;
      }
    }
    const t = new THREE.DataTexture(o, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
    t.mapping = THREE.EquirectangularReflectionMapping;
    t.colorSpace = THREE.LinearSRGBColorSpace;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.wrapS = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
  };
  return { ibl: make(512, 256, 5, 2), blur: make(128, 64, 3.2, 8), shift };
}

export const SKY_GLSL = /* glsl */ `
const float SE = ${SUN_ELEV.toFixed(5)}, PE = ${PHOTO_ELEV.toFixed(5)};
vec2 skyUv(vec3 d, float shift){ float e = asin(clamp(d.y,-1.0,1.0)), s = e <= 0.0 ? e : e < SE ? e*PE/SE : e - (SE-PE)*(1.0-(e-SE)/(1.5707963-SE)); return vec2(atan(d.z,d.x)*0.15915494+0.5+shift, s*0.31830989+0.5); }
`;
