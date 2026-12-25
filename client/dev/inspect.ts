/** Orthographic side views of raw models with a 5 cm grid, for reading off grip/muzzle coordinates. */
import * as THREE from 'three';
import type { Assets } from '../api.ts';
export function inspect(
  r: THREE.WebGLRenderer,
  A: Assets,
  name: string,
  cx: number,
  cy: number,
  span: number,
  view: string,
) {
  const s = new THREE.Scene();
  s.background = new THREE.Color('#555');
  s.add(new THREE.HemisphereLight('#fff', '#888', 4));
  const m = A.model(name);
  s.add(m);
  const a = innerWidth / innerHeight,
    c = new THREE.OrthographicCamera(-span * a, span * a, span, -span, -9, 9);
  c.position.set(cx, cy, 0);
  if (view === 'top') {
    c.position.set(cx, 0, cy);
    c.rotation.x = -Math.PI / 2;
  }
  if (view === 'side') {
    c.position.set(0, cy, cx);
    c.rotation.y = Math.PI / 2;
  }
  const st = span > 0.4 ? 0.1 : 0.02,
    g = new THREE.GridHelper(200 * st, 200, '#f00', '#333');
  if (view !== 'top') g.rotation.x = Math.PI / 2;
  if (view === 'side') g.rotation.z = Math.PI / 2;
  g.position.set(0, view === 'top' ? -1 : 0, view === 'top' ? 0 : -1);
  if (view === 'side') g.position.set(-1, 0, 0);
  s.add(g);
  r.render(s, c);
}
