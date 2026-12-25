import * as THREE from 'three';
import { loadAssets } from '../assets.ts';
import { inspect } from './inspect.ts';
import { PROP_KINDS, PROPS } from '../../shared/props.ts';
const Q = new URLSearchParams(location.search),
  info = document.getElementById('i')!;
const r = new THREE.WebGLRenderer({ antialias: true });
r.setPixelRatio(devicePixelRatio);
r.setSize(innerWidth, innerHeight);
r.shadowMap.enabled = true;
r.toneMapping = THREE.AgXToneMapping;
document.body.append(r.domElement);
const A = await loadAssets(r, (f, l) => (info.textContent = `${(f * 100) | 0}% ${l}`));
info.textContent = '';
const mode = Q.get('m') ?? 'props';
if (mode === 'inspect')
  inspect(r, A, Q.get('n')!, +(Q.get('x') ?? 0), +(Q.get('y') ?? 0), +(Q.get('s') ?? 0.5), Q.get('v') ?? 'front');
else if (mode === 'props') {
  const s = new THREE.Scene();
  s.environment = A.hdr;
  s.background = A.hdr;
  s.backgroundBlurriness = 0.3;
  const sun = new THREE.DirectionalLight('#ffd9a0', 4);
  sun.position.set(6, 6, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8 });
  s.add(sun);
  const g = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: '#77705f' }));
  g.rotation.x = -Math.PI / 2;
  g.receiveShadow = true;
  s.add(g);
  const only = Q.get('k');
  (only ? [only as never] : PROP_KINDS).forEach((k, i) => {
    const p = A.prop(k);
    p.position.set(only ? 0 : ((i % 10) - 4.5) * 1.35, PROPS[k].h[1], only ? 0 : i < 10 ? -1.2 : 1);
    p.rotation.y = +(Q.get('ry') ?? 0.4);
    s.add(p);
  });
  const c = new THREE.PerspectiveCamera(only ? 30 : 40, innerWidth / innerHeight, 0.05, 100),
    d = +(Q.get('d') ?? 10);
  c.position.set(0, d * 0.42, d);
  c.lookAt(0, only ? PROPS[only as never as 'hay'].h[1] : 0.6, 0);
  r.render(s, c);
  info.textContent = `draws ${r.info.render.calls} tris ${r.info.render.triangles}`;
} else {
  const { play } = await import('./actors-play.ts');
  await play(r, A, Q, info);
}
