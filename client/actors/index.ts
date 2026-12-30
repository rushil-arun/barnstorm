/** Everything that moves: loose props, other players, the first-person view, particles. */
import * as THREE from 'three';
import type { Actors, CreateActors } from '../api.ts';
import { SLOTS } from '../../shared/combat.ts';
import type { Quat, V3 } from '../../shared/math.ts';
import { PROPS, type PropKind, propDef } from '../../shared/props.ts';
import { World } from '../../shared/world.ts';
import { Fx, surfaceOf } from './fx.ts';
import { Soldier } from './soldier.ts';
import { ViewModel } from './viewmodel.ts';
import { weapon } from './weapons.ts';
import { Timers } from '../timers.ts';

interface PropView {
  kind: PropKind;
  obj: THREE.Group;
  p: V3; // where the simulation has it; the one in our hands is drawn elsewhere
  q: Quat;
  fuse: number; // seconds left, or -1
  led: {
    mat: THREE.MeshStandardMaterial;
    ctx: CanvasRenderingContext2D;
    tex: THREE.CanvasTexture;
    shown: string;
    on: boolean;
  } | null;
}
const RIM = () =>
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: { k: { value: 1 } },
    vertexShader:
      'varying vec3 n; varying vec3 v; void main(){ vec4 p = modelViewMatrix * vec4(position,1.); n = normalMatrix * normal; v = -p.xyz; gl_Position = projectionMatrix * p; }',
    fragmentShader:
      'uniform float k; varying vec3 n; varying vec3 v; void main(){ float f = pow(1. - abs(dot(normalize(n), normalize(v))), 2.6); gl_FragColor = vec4(vec3(1.,.86,.6) * (f * .55 + .012) * k, 1.); }',
  });

export const createActors: CreateActors = async (env, assets, map): Promise<Actors> => {
  const timers = new Timers(),
    rest = () => timers.sleep(0);
  /** One step of loading in a task of its own; timed as `actors:<name>`. */
  const stage = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    await rest();
    const start = performance.now(),
      out = await run();
    performance.measure(`actors:${name}`, { start });
    return out;
  };
  for (const w of SLOTS) await stage(w, () => weapon(assets, w));
  for (const k of Object.keys(PROPS) as PropKind[]) await stage(k, () => assets.prop(k));
  const ground = new World(map),
    view = await stage('view', () => new ViewModel(env, assets)),
    fx = await stage('fx', () => Fx.create(env, assets, (x, z) => ground.floor(x, z), rest));
  const props = new Map<number, PropView>(),
    players = new Map<number, Soldier>(),
    corpses: { id: number; s: Soldier }[] = [],
    rim = RIM(),
    glow = new THREE.Group(),
    a = new THREE.Vector3(),
    b = new THREE.Vector3();
  let lit: number | null = null,
    rimT = 0,
    carried = -1; // the prop in our hands, or on its way out of them
  const vec = (p: V3) => new THREE.Vector3(...p);
  const floorAt = (p: THREE.Vector3) => {
    const h = ground.raycast([p.x, p.y + 0.35, p.z], [0, -1, 0], 30);
    return h ? p.y + 0.35 - h.t : 0;
  };
  const drop = (id: number) => {
    const p = props.get(id);
    if (!p) return;
    if (lit === id) highlight(null);
    p.obj.removeFromParent();
    p.led?.mat.dispose();
    p.led?.tex.dispose();
    props.delete(id);
  };
  const highlight = (id: number | null) => {
    if (id === lit) return;
    lit = id;
    rimT = 0;
    glow.clear();
    glow.removeFromParent();
    const p = id === null ? undefined : props.get(id);
    if (!p) return;
    for (const c of p.obj.children) {
      const m = c as THREE.Mesh;
      if (m.isMesh && m !== (glow as THREE.Object3D)) glow.add(new THREE.Mesh(m.geometry, rim));
    }
    p.obj.add(glow);
  };
  const arm = (id: number, fuse: number) => {
    const p = props.get(id);
    if (!p) return;
    p.fuse = fuse;
    const led = p.obj.getObjectByName('led') as THREE.Mesh | undefined;
    if (!led || p.led) return;
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 64;
    const tex = new THREE.CanvasTexture(c),
      mat = (led.material as THREE.MeshStandardMaterial).clone();
    tex.colorSpace = THREE.SRGBColorSpace;
    mat.emissiveMap = tex;
    led.material = mat;
    p.led = { mat, ctx: c.getContext('2d')!, tex, shown: '', on: false };
  };
  const tickFuse = (p: PropView, dt: number) => {
    if (p.fuse < 0) return;
    p.fuse = Math.max(0, p.fuse - dt);
    if (p.kind === 'grenade') {
      fx.fuse(a.set(0, propDef('grenade').h[1] * 0.95, 0).applyMatrix4(p.obj.matrixWorld));
      return;
    }
    const L = p.led;
    if (!L) return;
    const text = p.fuse.toFixed(1).padStart(4, '0');
    if (text !== L.shown) {
      L.shown = text;
      L.ctx.fillStyle = '#100';
      L.ctx.fillRect(0, 0, 128, 64);
      L.ctx.fillStyle = '#ff2a12';
      L.ctx.font = 'bold 44px Menlo,monospace';
      L.ctx.textAlign = 'center';
      L.ctx.fillText(text, 64, 47);
      L.tex.needsUpdate = true;
    }
    const rate = p.fuse < 1.5 ? 9 : p.fuse < 3 ? 4.5 : 2;
    const on = (p.fuse * rate) % 1 > 0.5;
    // The timer may have landed face down, so the blink also shows on top.
    if (on && !L.on && !view.lift) fx.beacon(a.copy(p.obj.position).setY(p.obj.position.y + 0.19));
    L.on = on;
    L.mat.emissiveIntensity = on ? 7 : 1.6;
  };
  // Draw one of everything during the first frames, too small to see: no shader compiles or texture uploads mid-fight.
  const warm = new THREE.Group();
  let warmFrames = 4;
  {
    const quad = new THREE.PlaneGeometry(1, 1),
      led = assets.prop('bomb');
    warm.add(led, new THREE.Mesh(quad, rim));
    const lit = led.getObjectByName('led') as THREE.Mesh | undefined;
    if (lit) {
      const m = (lit.material as THREE.MeshStandardMaterial).clone();
      m.emissiveMap = assets.tex('weathered_planks').map;
      warm.add(new THREE.Mesh(lit.geometry, m));
    }
    warm.add(assets.prop('grenade'));
    for (const friend of [true, false])
      try {
        const s = await stage('soldier', () => new Soldier(assets, friend, 'warm'));
        for (const w of SLOTS) s.equip(w);
        for (const g of s.guns.values()) g.root.visible = true;
        warm.add(s.root);
      } catch {
        break; // the character file is optional in a fresh public checkout
      }
    for (const k of Object.keys(PROPS) as PropKind[]) warm.add(assets.prop(k));
    warm.traverse(o => (o.frustumCulled = false));
    warm.scale.setScalar(1e-5);
    env.scene.add(warm);
  }
  const act: Actors = {
    syncProps(list) {
      for (const id of [...props.keys()]) drop(id);
      for (const p of list) act.addProp(p);
    },
    addProp(p) {
      drop(p.id);
      const obj = assets.prop(p.kind);
      obj.position.set(...p.p);
      obj.quaternion.set(...p.q);
      env.scene.add(obj);
      props.set(p.id, { kind: p.kind, obj, p: p.p, q: p.q, fuse: -1, led: null });
      if (p.fuse !== undefined) arm(p.id, p.fuse);
    },
    removeProp(id, broken) {
      const p = props.get(id);
      if (!p) return;
      if (broken) fx.shatter(p.obj.position, propDef(p.kind).h, surfaceOf(propDef(p.kind).mat));
      drop(id);
    },
    poseProp(id, p, q) {
      const o = props.get(id);
      if (!o) return;
      o.p = p;
      o.q = q;
      o.obj.position.set(...p);
      o.obj.quaternion.set(...q);
    },
    propMesh: id => props.get(id)?.obj,
    armProp: arm,
    updatePlayers(list, info, myTeam, dt) {
      const seen = new Set<number>();
      for (const n of list) {
        if (corpses.some(c => c.id === n.id)) continue;
        seen.add(n.id);
        let s = players.get(n.id);
        if (!s) {
          const who = info.get(n.id);
          players.set(n.id, (s = new Soldier(assets, who?.team === myTeam, who?.name ?? '')));
          env.scene.add(s.root);
        }
        s.update(n, dt);
      }
      for (const [id, s] of players)
        if (!seen.has(id)) {
          s.dispose();
          players.delete(id);
        }
    },
    killPlayer(id, dir) {
      const s = players.get(id);
      if (!s) return;
      players.delete(id);
      s.die(vec(dir), floorAt);
      corpses.push({ id, s });
    },
    respawnAll() {
      for (const c of corpses) c.s.dispose();
      corpses.length = 0;
    },
    updateView(v, dt) {
      view.update(v, dt);
      if (v.heldId >= 0) carried = v.heldId;
      const c = props.get(carried);
      if (!c) return;
      c.obj.position.set(...c.p);
      c.obj.quaternion.set(...c.q);
      view.inHand(c.obj);
      c.obj.updateMatrixWorld(true);
      if (view.lift === 0 && v.heldId < 0) carried = -1;
    },
    viewFire: w => view.fire(w),
    viewThrow: () => view.throwProp(),
    viewKick: () => view.kick(),
    showView(on) {
      view.visible = on;
      view.root.visible = on;
    },
    highlight,
    shotFx(w, from, ends, hits, matOf) {
      const gun = w !== 'hatchet' && w !== 'grenade';
      if (from === null) view.muzzleWorld(a);
      else {
        a.set(...from);
        let best: Soldier | null = null,
          d = 9;
        for (const s of players.values()) {
          const q = b
            .copy(s.pos)
            .setY(s.pos.y + 1.5)
            .distanceToSquared(a);
          if (q < d) {
            d = q;
            best = s;
          }
        }
        if (best) {
          best.fire();
          best.muzzle(a);
        }
      }
      if (gun && ends.length) {
        const mean = new THREE.Vector3();
        for (const e of ends) mean.add(b.set(...e));
        mean.divideScalar(ends.length).sub(a).normalize();
        fx.muzzle(a, mean, from === null, w === 'shotgun');
        for (const e of ends) fx.tracer(a, b.set(...e), w === 'shotgun' ? 0.6 : 1);
      }
      const k = w === 'shotgun' ? 0.45 : w === 'hatchet' ? 0.7 : 1;
      for (const h of hits) fx.impact(vec(h.p), vec(h.n), surfaceOf(matOf(h)), k);
    },
    explosion: (at, r) => fx.explosion(vec(at), r),
    dust: (at, power) => fx.dust(vec(at), power),
    dig(holes, fresh) {
      ground.holes = [...holes];
      if (fresh) fx.dig(a.set(fresh.x, ground.floor(fresh.x, fresh.z), fresh.z));
    },
    update(dt, camera) {
      if (warmFrames > 0) {
        warmFrames--;
        view.warm(warmFrames > 0);
        if (!warmFrames) warm.removeFromParent();
      }
      for (const c of corpses) c.s.tickDead(dt);
      for (const p of props.values()) tickFuse(p, dt);
      rimT += dt;
      rim.uniforms.k.value = Math.min(1, rimT * 7) * (0.82 + 0.18 * Math.sin(rimT * 4));
      fx.update(dt, camera);
    },
  };
  return act;
};
