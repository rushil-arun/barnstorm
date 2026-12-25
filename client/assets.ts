/** Loads everything in public/assets once, behind the loading screen. */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { Assets, LoadAssets, PbrSet } from './api.ts';
import type { PropKind } from '../shared/props.ts';
import { buildProp } from './actors/propgen.ts';

export const loadAssets: LoadAssets = async (renderer, onProgress) => {
  const manifest = (await (await fetch('/assets/manifest.json')).json()) as {
    textures: string[];
    models: Record<string, unknown>;
    bytes: Record<string, number>;
  };
  const total = Object.values(manifest.bytes).reduce((a, b) => a + b, 0);
  let got = 0;
  const step = (key: string, label: string) => {
    got += manifest.bytes[key] ?? 0;
    onProgress(Math.min(0.97, got / total), label);
  };
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  // Bitmaps decode off the main thread; an <img> would decode during its first upload, in the middle of a frame.
  const bitmaps = new THREE.ImageBitmapLoader().setOptions({
    imageOrientation: 'flipY',
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const image = async (url: string) => {
    const t = new THREE.Texture(await bitmaps.loadAsync(url));
    t.flipY = false;
    t.needsUpdate = true;
    return t;
  };
  const gltfL = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const texs = new Map<string, PbrSet>(),
    gltfs = new Map<string, GLTF>();
  let hdr!: THREE.DataTexture, sky!: THREE.Texture;
  const tex = async (n: string, m: 'diff' | 'nor' | 'arm') => {
    const t = await image(`/assets/tex/${n}_${m}.webp`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    t.colorSpace = m === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    step(`tex/${n}_${m}.webp`, 'Materials');
    return t;
  };
  await Promise.all([
    ...manifest.textures.map(async n => {
      const [map, normalMap, arm] = await Promise.all([tex(n, 'diff'), tex(n, 'nor'), tex(n, 'arm')]);
      texs.set(n, { map, normalMap, arm });
    }),
    ...Object.keys(manifest.models).map(async n => {
      try {
        gltfs.set(n, await gltfL.loadAsync(`/assets/model/${n}.glb`));
      } catch (e) {
        if (n !== 'soldier') throw e;
        console.warn('soldier.glb missing: run `npm run assets`');
      }
      step(`model/${n}.glb`, 'Models');
    }),
    new HDRLoader().loadAsync('/assets/hdr/sky.hdr').then(t => {
      t.mapping = THREE.EquirectangularReflectionMapping;
      hdr = t as THREE.DataTexture;
      step('hdr/sky.hdr', 'Sky');
    }),
    image('/assets/hdr/sky.webp').then(t => {
      t.colorSpace = THREE.NoColorSpace;
      t.mapping = THREE.EquirectangularReflectionMapping;
      t.wrapS = THREE.RepeatWrapping;
      t.anisotropy = aniso;
      sky = t;
      step('hdr/sky.webp', 'Sky');
    }),
  ]);
  for (const g of gltfs.values())
    g.scene.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = m.receiveShadow = true;
      for (const x of Array.isArray(m.material) ? m.material : [m.material]) {
        const s = x as THREE.MeshStandardMaterial;
        for (const t of [s.map, s.normalMap, s.roughnessMap]) if (t) t.anisotropy = aniso;
        if (s.alphaTest > 0) s.transparent = false;
      }
    });
  const need = <T>(m: Map<string, T>, n: string): T => {
    const x = m.get(n);
    if (!x) throw new Error(`asset not found: ${n}`);
    return x;
  };
  const props = new Map<PropKind, THREE.Group>();
  const assets: Assets = {
    tex: n => need(texs, n),
    model: n => need(gltfs, n).scene.clone(true),
    hdr,
    sky,
    prop: k => {
      let g = props.get(k);
      if (!g) props.set(k, (g = buildProp(k, assets)));
      return g.clone(true);
    },
    gltf: n => {
      const g = need(gltfs, n);
      return { scene: g.scene as unknown as THREE.Group, animations: g.animations };
    },
  };
  onProgress(1, 'Ready');
  return assets;
};
