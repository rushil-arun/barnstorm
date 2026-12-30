/** Actors on a plain lit stage. ?m=view|players|boom|death, advanced to an exact moment so screenshots are repeatable; live=1 keeps running. */
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { Assets, Environment, ViewState } from '../api.ts';
import { createActors } from '../actors/index.ts';
import { Rig, SIDES, grip } from '../actors/rig.ts';
import { type WeaponId, SLOTS, WEAPONS, heldPose } from '../../shared/combat.ts';
import { buildMap } from '../../shared/map.ts';
import { type V3, addScaled } from '../../shared/math.ts';
import { type PropKind, propDef } from '../../shared/props.ts';
import { type NetPlayer, PF, type RosterEntry } from '../../shared/protocol.ts';

export async function play(r: THREE.WebGLRenderer, A: Assets, q: URLSearchParams, info: HTMLElement) {
  const num = (k: string, d: number) => +(q.get(k) ?? d),
    mode = q.get('m')!;
  const scene = new THREE.Scene(),
    viewScene = new THREE.Scene(),
    aspect = innerWidth / innerHeight,
    camera = new THREE.PerspectiveCamera(num('fov', 64), aspect, 0.05, 300),
    viewCamera = new THREE.PerspectiveCamera(50, aspect, 0.01, 10),
    sunDir = new THREE.Vector3(0.75, 0.55, 0.45).normalize();
  if (q.has('back')) sunDir.set(-0.4, 0.3, -0.8).normalize();
  for (const s of [scene, viewScene]) {
    s.environment = A.hdr;
    s.environmentIntensity = 0.7;
    const l = new THREE.DirectionalLight('#ffd3a0', 5);
    l.castShadow = true;
    l.shadow.mapSize.set(2048, 2048);
    l.shadow.bias = -0.0004;
    l.shadow.normalBias = s === scene ? 0.02 : 0.002;
    const e = s === scene ? 9 : 0.9;
    Object.assign(l.shadow.camera, { left: -e, right: e, top: e, bottom: -e, near: 0.1, far: 60 });
    l.position.copy(sunDir).multiplyScalar(s === scene ? 25 : 4);
    s.add(l, l.target);
  }
  scene.background = A.hdr;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.MeshStandardMaterial({ map: A.tex('rocky_trail').map.clone(), roughness: 1 }),
  );
  floor.material.map!.repeat.set(30, 30);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const none = () => undefined,
    env: Environment = {
      scene,
      camera,
      viewScene,
      viewCamera,
      sunDir,
      breakPieces: none,
      fallPieces: none,
      resetPieces: none,
      damageDecal: none,
      scorch: none,
      dig: () => undefined,
      setQuality: none,
      resize: none,
      render: none,
      stats: () => ({ draws: 0, tris: 0 }),
      warm: () => Promise.resolve(),
    };
  const act = await createActors(env, A, buildMap());
  r.shadowMap.enabled = true;
  r.autoClear = false;
  let draws = 0,
    tris = 0;
  const draw = () => {
    r.clear();
    r.render(scene, camera);
    draws = r.info.render.calls;
    tris = r.info.render.triangles;
    r.clearDepth();
    r.render(viewScene, viewCamera);
    draws += r.info.render.calls;
    tris += r.info.render.triangles;
  };
  if (mode === 'hand') {
    // Four copies of the left and right hand closing on a bar, to judge finger curl and palm direction.
    act.showView(false);
    for (let i = 0; i < 4; i++)
      for (const side of SIDES) {
        const body = SkeletonUtils.clone(A.gltf('soldier').scene),
          at = new THREE.Vector3(i * 0.3 - 0.45, side === 'Left' ? 1.35 : 1.1, 0),
          skins: THREE.SkinnedMesh[] = [];
        body.traverse(o => {
          const m = o as THREE.SkinnedMesh;
          if (m.isSkinnedMesh) skins.push(m);
          m.frustumCulled = false;
        });
        body.position.set(at.x, 0, 0.5);
        scene.add(body);
        body.updateMatrixWorld(true);
        for (const m of skins) {
          // keep only the hand
          const g = m.geometry.clone(),
            si = g.attributes.skinIndex,
            sw = g.attributes.skinWeight,
            ok = (v: number) => {
              let t = 0;
              for (let k = 0; k < 4; k++)
                if (m.skeleton.bones[si.getComponent(v, k)].name.includes(`${side}Hand`)) t += sw.getComponent(v, k);
              return t > 0.5;
            };
          const ix = [...(g.index!.array as Uint16Array)],
            out: number[] = [];
          for (let k = 0; k < ix.length; k += 3)
            if (ok(ix[k]) && ok(ix[k + 1]) && ok(ix[k + 2])) out.push(...ix.slice(k, k + 3));
          g.setIndex(out);
          m.geometry = g;
        }
        const rig = new Rig(skins.find(s => /Mesh/i.test(s.name)) ?? skins[0]),
          sg = side === 'Left' ? 1 : -1,
          space = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z);
        rig.hand(side, grip([-sg * 0.03, 0, 0.09], [0, 0, -1], [sg, 0, 0], i / 3), space, new THREE.Vector3(0, -1, 0));
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.012, 0.012, 0.2),
          new THREE.MeshStandardMaterial({ color: '#a33' }),
        );
        bar.position.copy(at);
        scene.add(bar);
        body.updateMatrixWorld(true);
      }
    camera.position.set(num('x', 0), num('y', 1.7), num('z', -0.9));
    camera.lookAt(0, 1.22, 0);
  }
  const DT = 1 / 60;
  let tick = 0,
    step: (dt: number, i: number) => void = () => undefined,
    end = 60;
  if (mode === 'view') {
    const w = (q.get('w') ?? 'rifle') as WeaponId,
      held = q.get('held') as PropKind | null,
      def = WEAPONS[w],
      warm = 80,
      at = num('t', 0),
      ev = q.get('ev'),
      release = q.has('drop') ? warm + num('drop', 4) : Infinity;
    camera.position.set(0, 1.66, 0);
    camera.rotation.set(num('pitch', 0), num('yaw', 0), 0, 'YXZ');
    viewCamera.quaternion.copy(camera.quaternion);
    viewCamera.position.copy(camera.position);
    if (held) act.addProp({ id: 1, kind: held, p: [0, 1, -1], q: [0, 0, 0, 1], holder: 0 });
    if (q.has('fire')) end = warm + num('fire', 2);
    else end = warm + Math.round(at * 60);
    step = (dt, i) => {
      const s: ViewState = {
        weapon: w,
        ads: num('ads', 0),
        reload: q.has('reload') ? def.reload * (1 - clampedReload(i, warm, def.reload, num('reload', 0.5), end)) : 0,
        reloadTotal: def.reload,
        swap: num('swap', 0),
        speed: num('speed', 0),
        grounded: true,
        crouch: q.has('crouch'),
        sprint: q.has('sprint'),
        zip: q.has('zip'),
        climbing: q.has('climb'),
        held: i > release ? null : held,
        heldId: held && i <= release ? 1 : -1,
        lookDX: num('dx', 0),
        lookDY: 0,
        velY: 0,
        using: num('using', 0),
      };
      if (held) {
        const p = heldPose(held, { p: [0, 0, 0], h: 1.8 }, camera.rotation.y, camera.rotation.x);
        if (i > release) p.p[2] -= ((i - release) / 60) * propDef(held).throwSpeed;
        act.poseProp(1, p.p, p.q);
      }
      if (i === warm && q.has('fire')) {
        act.viewFire(w);
        act.shotFx(w, null, [[0.3, 1.2, -30]], [], () => 'wood');
      }
      if (i === warm && ev === 'throw') act.viewThrow();
      if (i === warm && ev === 'kick') act.viewKick();
      if (i === warm && ev === 'swing') act.viewFire('hatchet');
      act.updateView(s, dt);
    };
    if (q.has('reload')) end = warm + Math.round(num('reload', 0.5) * def.reload * 60);
  } else if (mode !== 'hand') {
    act.showView(false);
    const look = (p: V3, t: V3) => {
      camera.position.set(...p);
      camera.lookAt(...t);
    };
    const roster = new Map<number, RosterEntry>();
    const mk = (id: number, o: Partial<NetPlayer> = {}): NetPlayer => {
      const team = id % 2 ? 1 : 0;
      roster.set(id, {
        id,
        name: `Player ${id}`,
        team,
        ready: true,
        bot: false,
        host: false,
        kills: 0,
        deaths: 0,
        dmg: 0,
        ping: 20,
      });
      return {
        id,
        flags: PF.ALIVE | PF.GROUND,
        p: [0, 0, 0],
        v: [0, 0, 0],
        yaw: Math.PI,
        pitch: 0,
        h: 1.8,
        hp: 100,
        slot: 0,
        held: -1,
        heldKind: null,
        ...o,
      };
    };
    if (mode === 'players') {
      camera.fov = num('fov', 38);
      camera.updateProjectionMatrix();
      const set = q.get('set') ?? (q.has('slip') ? 'slip' : 'idle'),
        yaw = num('yaw', Math.PI);
      const list: NetPlayer[] = [];
      const row = (os: Partial<NetPlayer>[]) =>
        os.forEach((o, i) => list.push(mk(i + 2, { p: [(i - (os.length - 1) / 2) * 1.25, 0, 0], yaw, ...o })));
      const G = PF.ALIVE | PF.GROUND,
        dir = (a: number, s: number): V3 => [-Math.sin(yaw + a) * s, 0, -Math.cos(yaw + a) * s];
      if (set === 'idle') row(SLOTS.map((_, slot) => slot).map(slot => ({ slot })));
      if (set === 'move')
        row([
          { v: dir(0, 5) },
          { v: dir(0, 7.4) },
          { v: dir(Math.PI / 2, 5) },
          { v: dir(Math.PI, 5) },
          { v: dir(-0.8, 5), slot: 2 },
        ]);
      if (set === 'pose')
        row([
          { h: 1.15 },
          { h: 1.15, v: dir(0, 2.7), slot: 1 },
          { h: 1.15, v: dir(0, 9), flags: G | PF.SLIDE },
          { flags: PF.ALIVE, v: [0, 3, 0] },
          { flags: PF.ALIVE | PF.CLIMB, v: [0, 3, 0] },
          { flags: PF.ALIVE | PF.ZIP, v: dir(0, 15) },
        ]);
      const slip = num('slip', 0); // everyone walks at this speed; prints how fast planted feet slide
      if (slip)
        row([0, Math.PI / 4, Math.PI / 2, Math.PI].map(a => ({ v: dir(a, slip), h: q.has('low') ? 1.15 : 1.8 })));
      if (set === 'aim')
        row([
          { pitch: 0.9 },
          { pitch: -0.7 },
          { pitch: 0.4, slot: 2 },
          { flags: G | PF.RELOAD },
          { flags: G | PF.ADS, slot: 1 },
        ]);
      if (set === 'hold')
        row(
          (['crate', 'ladder', 'barrel', 'bucket', 'plank'] as PropKind[]).map((k, i) => ({
            held: i + 50,
            heldKind: k,
          })),
        );
      for (const n of list)
        if (n.heldKind) act.addProp({ id: n.held, kind: n.heldKind, p: [0, 0, 0], q: [0, 0, 0, 1], holder: n.id });
      const toes = new Map<THREE.Object3D, { p: THREE.Vector3; at: { y: number; v: number }[] }>();
      const slipped = (dt: number) => {
        scene.traverse(o => {
          if (!/ToeBase$/.test(o.name)) return;
          const p = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld),
            t = toes.get(o);
          if (!t) return void toes.set(o, { p, at: [] });
          t.at.push({ y: p.y, v: Math.hypot(p.x - t.p.x, p.z - t.p.z) / dt });
          t.p = p;
        });
        const out = [...toes.values()].map(t => {
          const low = Math.min(...t.at.map(a => a.y)),
            vs = t.at
              .filter(a => a.y < low + 0.02)
              .map(a => a.v)
              .sort((a, b) => a - b);
          return `${(vs[vs.length >> 1] ?? 0).toFixed(2)}/${(vs[(vs.length * 0.8) | 0] ?? 0).toFixed(2)}`;
        });
        Object.assign(window, { slip: out.join(' ') });
      };
      const d = num('d', 6.5),
        ca = num('ca', 0.25),
        tx = num('tx', 0);
      look([tx + Math.sin(ca) * d, num('cy', 1.5), Math.cos(ca) * d], [tx, num('ty', 0.95), 0]);
      end = num('n', 70);
      step = (dt, i) => {
        if (slip) for (const n of list) n.p = addScaled(n.p, n.v, dt);
        act.updatePlayers(list, roster, 0, dt);
        if (slip && i > 60) slipped(dt);
        for (const n of list)
          if (n.heldKind) {
            const p = heldPose(n.heldKind, n, n.yaw, n.pitch);
            act.poseProp(n.held, p.p, p.q);
          }
        if (q.has('shoot') && i === end - 2)
          for (const n of list) act.shotFx(SLOTS[n.slot], [n.p[0], 1.6, n.p[2]], [[n.p[0], 1.2, 20]], [], () => 'wood');
      };
    } else if (mode === 'death') {
      look([num('cx', 2.4), 1.7, 4.2], [0, 0.6, 0]);
      const ns = [mk(2, { p: [-0.8, 0, 0] }), mk(3, { p: [0.8, 0, 0], v: [0, 0, 5] })];
      end = 60 + num('n', 60);
      step = (dt, i) => {
        if (i < 60) act.updatePlayers(ns, roster, 0, dt);
        if (i === 60) {
          act.killPlayer(2, [0.2, 0, -1]);
          act.killPlayer(3, [-1, 0, 0.3]);
        }
        if (i > 60) act.updatePlayers([], roster, 0, dt);
      };
    } else if (mode === 'boom') {
      look([num('cx', 0), num('cy', 2.2), num('d', 13)], [num('cx', 0), num('ty', 1.4), 0]);
      const kinds: PropKind[] = ['crate', 'chair', 'barrel', 'hay'];
      kinds.forEach((k, i) =>
        act.addProp({ id: i, kind: k, p: [(i - 1.5) * 2, propDef(k).h[1], -1], q: [0, 0, 0, 1], holder: -1 }),
      );
      end = 10 + num('n', 8);
      step = (_dt, i) => {
        if (i !== 10) return;
        const e = q.get('ev') ?? 'boom';
        if (e === 'boom') act.explosion([0, 0.3, 0], num('r', 5.5), 'barrel_red');
        if (e === 'dust') act.dust([0, 0, 0], 1);
        if (e === 'shatter') kinds.forEach((_k, j) => act.removeProp(j, true));
        if (e === 'impact')
          ['wood', 'brick', 'metal', 'glass', 'ground', 'player', 'hay'].forEach((m, j) =>
            act.shotFx(
              'rifle',
              [9, 1.5, 6],
              [[(j - 3) * 0.8, 1.2, 0]],
              [{ p: [(j - 3) * 0.8, 1.2, 0], n: [0, 0, 1], on: 'piece', id: 0 }],
              () => m,
            ),
          );
      };
    }
  }
  const advance = () => {
    camera.updateMatrixWorld();
    viewCamera.updateMatrixWorld();
    step(DT, tick);
    act.update(DT, camera);
    tick++;
  };
  while (tick < end) advance();
  if (q.has('o')) {
    // look at the first-person rig from outside: o=yaw offset, oy, od distance, tz how far ahead
    const t = new THREE.Vector3(num('tx', 0.13), num('ty', -0.17), -num('tz', 0.5)).applyMatrix4(
      viewCamera.matrixWorld,
    );
    viewCamera.position
      .copy(t)
      .add(
        new THREE.Vector3(Math.sin(num('o', 0)), num('oy', 0.3), Math.cos(num('o', 0))).multiplyScalar(num('od', 0.6)),
      );
    viewCamera.lookAt(t);
    viewCamera.updateMatrixWorld();
  }
  draw();
  info.textContent = `${q.toString()}  draws ${draws} tris ${tris}`;
  document.title = 'ready';
  if (q.has('live')) {
    const loop = () => {
      advance();
      draw();
      requestAnimationFrame(loop);
    };
    loop();
  }
}
/** Reload progress that arrives at `at` on the last frame. */
const clampedReload = (i: number, warm: number, total: number, at: number, _end: number) =>
  Math.min(at, Math.max(0.001, (i - warm) / 60 / total || 0.001));
