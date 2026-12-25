/** Another player's body: animation clips for the legs, everything above the waist driven by where they aim. */
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { Assets } from '../api.ts';
import { SLOTS, type WeaponId, heldPose } from '../../shared/combat.ts';
import { clamp, lerpAngle, wrapAngle } from '../../shared/math.ts';
import { type PropKind, propDef } from '../../shared/props.ts';
import { type NetPlayer, PF } from '../../shared/protocol.ts';
import { type Grip, Rig, SIDES, type Side, grip } from './rig.ts';
import { Ragdoll } from './ragdoll.ts';
import { type Weapon, weapon } from './weapons.ts';

const v1 = new THREE.Vector3(),
  v2 = new THREE.Vector3(),
  q1 = new THREE.Quaternion(),
  q2 = new THREE.Quaternion(),
  UP = new THREE.Vector3(0, 1, 0),
  ONE = new THREE.Vector3(1, 1, 1);
const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
let strideCache: { walk: number; run: number } | null = null;
/** Ground speed at which each clip's planted foot stands still, measured from the clip itself. */
function strides(root: THREE.Object3D, clips: Record<string, THREE.AnimationClip>) {
  if (strideCache) return strideCache;
  const m = new THREE.AnimationMixer(root),
    foot = root.getObjectByName('mixamorigLeftToeBase') ?? root.getObjectByName('mixamorig:LeftToeBase')!;
  const measure = (c: THREE.AnimationClip) => {
    const a = m.clipAction(c).play(),
      n = 60,
      pts: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i++) {
      m.setTime((c.duration * i) / n);
      root.updateMatrixWorld(true);
      pts.push(root.worldToLocal(new THREE.Vector3().setFromMatrixPosition(foot.matrixWorld)));
    }
    a.stop();
    const low = Math.min(...pts.map(p => p.y)),
      vs: number[] = [];
    for (let i = 0; i < n; i++)
      if (pts[i].y < low + 0.025) vs.push(Math.abs(pts[i + 1].z - pts[i].z) / (c.duration / n));
    vs.sort((x, y) => x - y);
    return vs[vs.length >> 1] || 2;
  };
  strideCache = { walk: measure(clips.Walk), run: measure(clips.Run) };
  m.stopAllAction();
  return strideCache;
}
const sleeves = new Map<Side, THREE.BufferGeometry>();
/** A cloth band that hugs the upper arm: its outline is taken from the mesh itself. In the arm bone's space. */
function sleeve(rig: Rig, s: Side) {
  const ready = sleeves.get(s);
  if (ready) return ready;
  const N = 28,
    ROWS = 4,
    axis = rig.bindP[`${s}ForeArm`].clone(),
    len = axis.length(),
    g = rig.skin.geometry,
    inv = rig.bind[`${s}Arm`].clone().invert(),
    bone = rig.skin.skeleton.bones.indexOf(rig.bones[`${s}Arm`]),
    pts: THREE.Vector3[] = [];
  axis.normalize();
  const x = new THREE.Vector3(1, 0, 0).cross(axis).normalize(),
    y = new THREE.Vector3().crossVectors(axis, x);
  for (let i = 0; i < g.attributes.position.count; i++)
    for (let k = 0; k < 4; k++)
      if (g.attributes.skinIndex.getComponent(i, k) === bone && g.attributes.skinWeight.getComponent(i, k) > 0.4) {
        const p = new THREE.Vector3()
          .fromBufferAttribute(g.attributes.position, i)
          .applyMatrix4(rig.skin.bindMatrix)
          .applyMatrix4(inv);
        pts.push(new THREE.Vector3(p.dot(x), p.dot(y), p.dot(axis) / len));
      }
  const pos: number[] = [],
    idx: number[] = [];
  for (let r = 0; r < ROWS; r++) {
    const t = 0.5 + (r / (ROWS - 1)) * 0.27,
      radius = Array.from({ length: N }, (_, i) => {
        const cs = Math.cos((i / N) * 6.2832),
          sn = Math.sin((i / N) * 6.2832);
        // support function: a stretched band is convex
        return pts.reduce((m, p) => (Math.abs(p.z - t) < 0.22 ? Math.max(m, p.x * cs + p.y * sn) : m), 3);
      });
    for (let i = 0; i <= N; i++) {
      const q = i % N,
        h = 6.2832 / N,
        d = (radius[(q + 1) % N] - radius[(q + N - 1) % N]) / (2 * h),
        cs = Math.cos(q * h),
        sn = Math.sin(q * h),
        R = radius[q] + 0.35;
      const p = new THREE.Vector3()
        .addScaledVector(x, R * cs - d * sn)
        .addScaledVector(y, R * sn + d * cs)
        .addScaledVector(axis, t * len);
      pos.push(p.x, p.y, p.z);
      if (r && i < N) {
        const a = r * (N + 1) + i,
          b = a - N - 1;
        idx.push(b, b + 1, a, a, b + 1, a + 1);
      }
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(idx);
  out.computeVertexNormals();
  sleeves.set(s, out);
  return out;
}
export const TEAM = {
  friend: { cloth: '#7d8c9c', band: '#123a8c', name: '#a9ccff' },
  enemy: { cloth: '#9c8068', band: '#b3200c', name: '#ffb29c' },
};
const mats = new Map<string, THREE.Material>();

export class Soldier {
  readonly root = new THREE.Group();
  readonly guns = new Map<WeaponId, Weapon>();
  readonly gun = new THREE.Group();
  dead = false;
  pos = new THREE.Vector3();
  heading = 0;
  private rig: Rig;
  private mixer: THREE.AnimationMixer;
  private act: Record<string, THREE.AnimationAction> = {};
  private stride: { walk: number; run: number };
  private clipLen: { walk: number; run: number };
  private yaw = 0;
  private twist = 0;
  private legYaw = 0;
  private lowered = 0;
  private air = 0;
  private slide = 0;
  private carry = 0;
  private ready = 0;
  private recoil = 0;
  private reloadT = 0;
  private phase = 0;
  private speed = 0;
  private vel = new THREE.Vector3();
  private fresh = true;
  private cur: WeaponId = 'rifle';
  private doll: Ragdoll | null = null;
  private gunFall: { v: THREE.Vector3; to: THREE.Quaternion; done: boolean } | null = null;
  private tag: THREE.Sprite | null = null;
  private A: Assets;
  constructor(A: Assets, friend: boolean, name: string) {
    this.A = A;
    const src = A.gltf('soldier'),
      body = SkeletonUtils.clone(src.scene),
      look = friend ? TEAM.friend : TEAM.enemy,
      skins: THREE.SkinnedMesh[] = [];
    body.traverse(o => {
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      skins.push(m);
      const base = m.material as THREE.MeshStandardMaterial,
        key = base.name + friend;
      let t = mats.get(key) as THREE.MeshStandardMaterial | undefined;
      if (!t) {
        t = base.clone();
        t.color.set(look.cloth);
        t.roughness = 0.82;
        t.metalness = 0;
        mats.set(key, t);
      }
      m.material = t;
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
    });
    this.root.add(body);
    this.rig = new Rig(skins.find(s => /Mesh/i.test(s.name)) ?? skins[0]);
    const clips = Object.fromEntries(src.animations.map(c => [c.name, c]));
    this.stride = strides(body, clips);
    this.clipLen = { walk: clips.Walk.duration, run: clips.Run.duration };
    this.mixer = new THREE.AnimationMixer(body);
    for (const n of ['Idle', 'Walk', 'Run']) {
      this.act[n] = this.mixer.clipAction(clips[n]).play();
      this.act[n].setEffectiveWeight(n === 'Idle' ? 1 : 0);
    }
    // Armbands: readable at a glance without repainting the uniform.
    const cloth = new THREE.MeshStandardMaterial({
      color: look.band,
      roughness: 0.75,
      side: THREE.DoubleSide,
      emissive: look.band,
      emissiveIntensity: 0.1,
    });
    for (const s of SIDES) {
      const arm = this.rig.bones[`${s}Arm`],
        band = new THREE.Mesh(sleeve(this.rig, s), cloth);
      band.castShadow = true;
      arm.add(band);
    }
    if (friend) this.addTag(name, look.name);
    this.root.add(this.gun);
    this.root.matrixAutoUpdate = true;
  }
  private addTag(name: string, colour: string) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 48;
    const x = c.getContext('2d')!;
    x.font = '600 28px "Helvetica Neue",Arial,sans-serif';
    x.textAlign = 'center';
    x.shadowColor = 'rgba(0,0,0,.85)';
    x.shadowBlur = 6;
    x.fillStyle = colour;
    x.fillText(name.slice(0, 16), 128, 33);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    this.tag = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: t,
        depthTest: false,
        transparent: true,
        sizeAttenuation: false,
        toneMapped: false,
      }),
    );
    this.tag.scale.set(0.16, 0.03, 1);
    this.tag.renderOrder = 20;
    this.root.add(this.tag);
  }
  private equip(id: WeaponId) {
    let w = this.guns.get(id);
    if (!w) {
      w = weapon(this.A, id);
      this.guns.set(id, w);
      this.gun.add(w.root);
    }
    for (const [k, g] of this.guns) g.root.visible = k === id;
    this.cur = id;
    return w;
  }
  fire() {
    this.recoil = 1;
  }
  muzzle(out: THREE.Vector3) {
    this.gun.updateWorldMatrix(true, false);
    return out.copy(this.guns.get(this.cur)?.muzzle ?? v1.set(0, 0, 0)).applyMatrix4(this.gun.matrixWorld);
  }
  update(n: NetPlayer, dt: number) {
    const w = this.equip(SLOTS[n.slot] ?? 'rifle'),
      rig = this.rig,
      B = rig.bones,
      f = n.flags,
      ground = !!(f & PF.GROUND),
      climb = !!(f & PF.CLIMB),
      zip = !!(f & PF.ZIP);
    this.pos.set(...n.p);
    this.vel.set(...n.v);
    const speed = ground ? Math.hypot(n.v[0], n.v[2]) : 0;
    this.speed += (speed - this.speed) * damp(14, dt);
    if (this.fresh) {
      this.yaw = n.yaw;
      this.legYaw = n.yaw;
      this.fresh = false;
    }
    this.yaw = lerpAngle(this.yaw, n.yaw, damp(30, dt));
    this.heading = this.yaw;
    // ---- legs follow the direction of travel; backpedal instead of twisting past ~100 degrees
    let back = 1,
      want = this.yaw;
    if (this.speed > 0.6 && ground) {
      const travel = Math.atan2(-n.v[0], -n.v[2]),
        rel = wrapAngle(travel - this.yaw);
      if (Math.abs(rel) > 1.75) {
        back = -1;
        want = this.yaw + wrapAngle(rel + Math.PI);
      } else want = travel;
      this.legYaw = lerpAngle(this.legYaw, want, damp(11, dt));
    } else if (Math.abs(wrapAngle(this.yaw - this.legYaw)) > 0.85 || !ground)
      this.legYaw = lerpAngle(this.legYaw, this.yaw, damp(8, dt)); // stand still, turn the feet only when needed
    this.twist = clamp(wrapAngle(this.yaw - this.legYaw), -1.3, 1.3);
    this.legYaw = this.yaw - this.twist;
    this.root.position.copy(this.pos);
    this.root.rotation.set(0, this.legYaw, 0);
    const lower = clamp((1.8 - n.h) / 0.65, 0, 1),
      sliding = f & PF.SLIDE ? 1 : 0;
    this.lowered += (lower - this.lowered) * damp(18, dt);
    this.slide += (sliding - this.slide) * damp(14, dt);
    this.air += ((ground || climb || zip ? 0 : 1) - this.air) * damp(12, dt);
    this.carry += ((n.held >= 0 || zip || climb ? 1 : 0) - this.carry) * damp(16, dt);
    this.recoil = Math.max(0, this.recoil - dt * 7);
    this.reloadT = f & PF.RELOAD ? this.reloadT + dt : 0;
    const sprint = this.speed > 6 && !(f & (PF.ADS | PF.FIRE)) && this.recoil <= 0 ? 1 : 0;
    this.ready += (sprint - this.ready) * damp(9, dt);
    // ---- clip blend, with playback rate matched to the ground so feet stay planted
    const s = this.speed * (1 - this.slide),
      still = 1 - clamp(s / 1.2, 0, 1),
      run = clamp((s - 2.4) / 2, 0, 1) * (1 - still),
      walk = (1 - still) * (1 - run),
      crouchStride = 1 - 0.15 * this.lowered;
    this.act.Idle.setEffectiveWeight(still);
    this.act.Walk.setEffectiveWeight(walk);
    this.act.Run.setEffectiveWeight(run);
    const rate =
      ((s / (this.stride.walk * this.clipLen.walk)) * walk + (s / (this.stride.run * this.clipLen.run)) * run) /
      Math.max(1e-3, walk + run) /
      crouchStride;
    this.phase = (this.phase + rate * back * dt + 1) % 1;
    this.act.Walk.time = this.phase * this.clipLen.walk;
    this.act.Run.time = this.phase * this.clipLen.run;
    this.act.Walk.setEffectiveTimeScale(0);
    this.act.Run.setEffectiveTimeScale(0);
    this.mixer.update(dt);
    this.root.updateMatrixWorld(true);
    this.legs(climb, zip);
    this.torso(n, climb, zip);
    this.arms(n, w, climb, zip);
    B.Head.updateWorldMatrix(true, false);
    if (this.tag) {
      this.root.worldToLocal(v1.setFromMatrixPosition(B.Head.matrixWorld));
      this.tag.position.set(v1.x, v1.y + 0.42, v1.z);
    }
  }
  private legs(climb: boolean, zip: boolean) {
    const B = this.rig.bones,
      drop = 0.5 * this.lowered * (1 - this.slide) + 0.62 * this.slide,
      ax = v1.set(0, 0, -1).transformDirection(this.root.matrixWorld).clone(); // forward
    if (drop < 0.005 && this.air < 0.02 && !climb && !zip) return;
    const side = new THREE.Vector3().crossVectors(ax, UP);
    const feet = {} as Record<Side, THREE.Vector3>,
      fq = {} as Record<Side, THREE.Quaternion>;
    for (const s of SIDES) {
      feet[s] = new THREE.Vector3().setFromMatrixPosition(B[`${s}Foot`].matrixWorld);
      fq[s] = B[`${s}Foot`].getWorldQuaternion(new THREE.Quaternion());
    }
    const hips = B.Hips;
    v2.setFromMatrixPosition(hips.matrixWorld);
    v2.y -= drop;
    v2.addScaledVector(ax, -0.1 * this.lowered * (1 - this.slide));
    hips.position.copy(hips.parent!.worldToLocal(v2));
    hips.updateWorldMatrix(false, true);
    if (this.slide > 0.01) this.rig.turn(hips, q1.setFromAxisAngle(side, 0.6 * this.slide));
    for (const s of SIDES) {
      const sg = s === 'Left' ? -1 : 1,
        t = feet[s],
        L = this.slide;
      if (L > 0.01) {
        v2.copy(this.pos)
          .addScaledVector(ax, sg > 0 ? 0.85 : 0.35)
          .addScaledVector(side, sg * 0.14);
        v2.y += sg > 0 ? 0.12 : 0.1;
        t.lerp(v2, L);
      }
      if (this.air > 0.01) {
        const tuck = clamp(this.vel.y * 0.03, -0.05, 0.16);
        t.y += this.air * (0.16 + tuck + (sg > 0 ? 0.1 : 0));
        t.addScaledVector(ax, this.air * (sg > 0 ? 0.16 : -0.2));
      }
      if (climb) {
        const step = this.pos.y / 0.34 + (sg > 0 ? 0.5 : 0),
          u = step - Math.floor(step);
        t.copy(this.pos)
          .addScaledVector(ax, 0.26)
          .addScaledVector(side, sg * 0.13);
        t.y += 0.1 + 0.34 * (1 - u) + (sg > 0 ? 0 : 0.05);
      }
      if (zip) {
        t.copy(this.pos)
          .addScaledVector(ax, sg > 0 ? 0.12 : -0.1)
          .addScaledVector(side, sg * 0.1);
        t.y += 0.1 + (sg > 0 ? 0.12 : 0);
      }
      const pole = ax.clone().addScaledVector(side, sg * (0.25 + 0.35 * this.lowered));
      this.rig.ik(`${s}UpLeg`, `${s}Leg`, `${s}Foot`, t, pole);
      if (this.slide < 0.5 && !zip) this.rig.setWorldQ(B[`${s}Foot`], fq[s]);
    }
  }
  private torso(n: NetPlayer, climb: boolean, zip: boolean) {
    const rig = this.rig,
      B = rig.bones,
      right = v2.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).clone(),
      long = this.cur === 'rifle' || this.cur === 'shotgun',
      blade = (1 - this.carry) * (long ? -0.42 : -0.12), // left shoulder forward
      lean = 0.62 * this.lowered * (1 - this.slide) + 0.07 * clamp(this.speed / 7, 0, 1) - 0.25 * this.slide,
      pitch = climb || zip ? 0 : n.pitch * 0.62;
    const spine = ['Spine', 'Spine1', 'Spine2'];
    // The clips swing the chest a lot; settle it towards its rest pose so the aim is steady.
    for (const b of spine) B[b].quaternion.slerp(rig.bindQ[b], 0.6);
    B.Spine.updateWorldMatrix(true, true);
    for (const b of spine) {
      q1.setFromAxisAngle(right, (pitch - lean) / 3);
      q2.setFromAxisAngle(UP, (this.twist + blade) / 3);
      rig.turn(B[b], q1.multiply(q2));
      for (const c of B[b].children) c.updateWorldMatrix(false, true);
    }
    // Head looks where the player looks.
    const head = B.Head;
    rig.toBind('Neck', 'Head');
    B.Neck.updateWorldMatrix(false, true);
    const look = q1.setFromEuler(new THREE.Euler(n.pitch * 0.8, this.yaw, 0, 'YXZ')).multiply(this.headRest());
    rig.setWorldQ(B.Neck, B.Neck.getWorldQuaternion(new THREE.Quaternion()).slerp(this.neckLook(look), 0.4));
    head.updateWorldMatrix(false, false);
    rig.setWorldQ(head, look);
  }
  private rest: THREE.Quaternion | null = null;
  private neckToHead: THREE.Quaternion | null = null;
  /** World rotation of the head when the body faces yaw 0 in its bind pose. */
  private headRest() {
    if (!this.rest) {
      // mesh space is z-up and faces -y; world is y-up and faces -z
      const up = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
      this.rest = up.multiply(
        new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(this.rig.bind.Head)),
      );
      this.rest.premultiply(this.modelFacing());
    }
    return this.rest;
  }
  private modelFacing() {
    // Which way does the model look? The toes tell.
    const toe = new THREE.Vector3()
      .setFromMatrixPosition(this.rig.bind.LeftToeBase)
      .sub(v1.setFromMatrixPosition(this.rig.bind.LeftFoot));
    const world = new THREE.Vector3(toe.x, toe.z, -toe.y);
    return new THREE.Quaternion().setFromAxisAngle(UP, Math.abs(Math.atan2(-world.x, -world.z)) > 1.5 ? Math.PI : 0);
  }
  private neckLook(head: THREE.Quaternion) {
    this.neckToHead ??= this.rig.bindQ.Head.clone().invert();
    return head.clone().multiply(this.neckToHead);
  }
  private arms(n: NetPlayer, w: Weapon, climb: boolean, zip: boolean) {
    const B = this.rig.bones,
      aim = q1.setFromEuler(new THREE.Euler(n.pitch, this.yaw, 0, 'YXZ')).clone(),
      yawQ = new THREE.Quaternion().setFromAxisAngle(UP, this.yaw),
      chest = new THREE.Vector3().setFromMatrixPosition(B.Neck.matrixWorld),
      at = new THREE.Vector3(),
      q = aim.clone(),
      id = w.id;
    const E = (x: number, y: number, z: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
    // Weapon root relative to the base of the neck, in aim space.
    if (id === 'rifle') at.set(0.1, -0.1, -0.68);
    else if (id === 'shotgun') at.set(0.11, -0.05, -0.56);
    else if (id === 'pistol') at.set(0.05, -0.08, -0.52);
    else if (id === 'hatchet') {
      const sw = this.recoil > 0 ? Math.sin(this.recoil * Math.PI) : 0;
      at.set(0.27 - 0.2 * sw, -0.2 + 0.14 * sw, -0.34 - 0.16 * sw);
      q.multiply(E(-0.25 - 1.1 * sw, 0.1 * sw, 0.1 + 0.4 * sw));
    } else {
      at.set(0.27, -0.18 + 0.4 * this.recoil, -0.32 - 0.1 * this.recoil);
      q.multiply(E(-0.2, 0, 0));
    }
    const long = id === 'rifle' || id === 'shotgun';
    if (this.ready > 0.01 && this.carry < 0.5) {
      const r = this.ready;
      q.copy(aim)
        .slerp(yawQ, r)
        .multiply(long ? E(-0.42 * r, 0.75 * r, 0.1 * r) : E(-0.5 * r, 0.1 * r, 0));
      if (long) at.lerp(v1.set(0.17, -0.3, -0.52), r);
      else at.lerp(v1.set(0.2, -0.32, -0.32), r);
    }
    if (this.reloadT > 0 && long) q.multiply(E(0.12, 0, 0.35));
    at.z += this.recoil * (long ? 0.045 : 0.02);
    if (id === 'pistol') q.multiply(E(this.recoil * 0.12, 0, 0));
    this.gun.position.copy(at.applyQuaternion(aim).add(chest));
    this.gun.quaternion.copy(q);
    if (this.carry > 0.5) {
      // hands are full: weapon goes on the back
      this.gun.position
        .copy(chest)
        .add(v1.set(long ? 0.02 : 0.2, long ? -0.36 : -0.52, long ? 0.24 : 0.06).applyQuaternion(yawQ));
      this.gun.quaternion.copy(yawQ).multiply(long ? E(1.35, 0, 0.45) : E(-1.4, 0, 0));
    }
    // gun is a child of root: convert world to local
    this.root.worldToLocal(this.gun.position);
    this.gun.quaternion.premultiply(q2.copy(this.root.quaternion).invert());
    this.gun.updateMatrixWorld(true);
    const pole = (s: Side) =>
      v2
        .set(s === 'Left' ? -0.35 : 0.75, -1, 0.1)
        .applyQuaternion(yawQ)
        .clone();
    if (climb || zip) {
      for (const s of SIDES) {
        const sg = s === 'Left' ? -1 : 1,
          m = new THREE.Matrix4().compose(this.pos, yawQ, ONE);
        let y = 2.0,
          z = -0.02;
        if (climb) {
          const step = this.pos.y / 0.34 + (sg > 0 ? 0 : 0.5),
            u = step - Math.floor(step);
          y = 1.32 + 0.34 * (1 - u);
          z = -0.36;
        }
        const g = grip([sg * (climb ? 0.17 : 0.07), y, z], [0, 1, climb ? -0.5 : 0], [0, 0, -1], 0.9);
        this.rig.hand(
          s,
          g,
          m,
          v2
            .set(sg * 0.8, -0.6, 0.2)
            .applyQuaternion(yawQ)
            .clone(),
        );
      }
      return;
    }
    if (n.heldKind) {
      this.holdProp(n, n.heldKind, pole);
      return;
    }
    this.rig.hand('Right', w.right, this.gun.matrixWorld, pole('Right'));
    if (id === 'hatchet' || id === 'grenade') {
      const m = new THREE.Matrix4().compose(chest, yawQ, ONE);
      this.rig.hand('Left', grip([-0.2, -0.42, -0.2], [0.25, -0.2, -1], [0.8, -0.2, 0], 0.45), m, pole('Left'));
      return;
    }
    // Slide the support hand back along the gun until the arm can reach it.
    const L: Grip = { ...w.left, p: w.left.p.clone() },
      sh = new THREE.Vector3().setFromMatrixPosition(B.LeftArm.matrixWorld);
    if (this.reloadT > 0) {
      const u = (Math.sin(this.reloadT * 5.5) + 1) / 2;
      L.p.add(v1.set(-0.02, -0.16 * u, 0.16));
    }
    for (let i = 0; i < 8 && v1.copy(L.p).applyMatrix4(this.gun.matrixWorld).distanceTo(sh) > 0.53; i++) L.p.z += 0.03;
    this.rig.hand('Left', L, this.gun.matrixWorld, pole('Left'));
  }
  private holdProp(n: NetPlayer, kind: PropKind, pole: (s: Side) => THREE.Vector3) {
    const h = heldPose(kind, n, n.yaw, n.pitch),
      d = propDef(kind),
      m = new THREE.Matrix4().compose(v1.set(...h.p), q1.set(...h.q), ONE),
      long = kind === 'ladder' || kind === 'plank';
    for (const s of SIDES) {
      const sg = s === 'Left' ? -1 : 1;
      const g = long
        ? grip([d.h[0] * (kind === 'ladder' ? 0.75 : 0.2), -sg * 0.25, 0.08], [-0.35, 0, -1], [-1, 0, 0], 0.75)
        : grip(
            [sg * (Math.min(d.h[0], 0.45) + 0.03), -d.h[1] * 0.3, Math.min(d.h[2] * 0.5, 0.2) + 0.08],
            [0, -0.1, -1],
            [-sg, 0, 0],
            0.22,
          );
      this.rig.hand(s, g, m, pole(s));
    }
  }
  die(dir: THREE.Vector3, floor: (p: THREE.Vector3) => number) {
    if (this.dead) return;
    this.dead = true;
    if (this.tag) this.tag.visible = false;
    this.root.updateMatrixWorld(true);
    const push = dir.clone().setY(0);
    if (push.lengthSq() > 0) push.normalize();
    push.multiplyScalar(2.6).setY(0.5);
    this.doll = new Ragdoll(this.rig, this.vel.clone().multiplyScalar(0.7), push, floor);
    const flat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, this.yaw + Math.random() * 2 - 1, (Math.random() < 0.5 ? 1 : -1) * 1.5, 'YXZ'),
    );
    this.gunFall = {
      v: this.vel.clone().multiplyScalar(0.5).add(push.multiplyScalar(0.4)).setY(1),
      to: flat.premultiply(this.root.quaternion.clone().invert()),
      done: false,
    };
    this.floor = floor;
  }
  private floor: (p: THREE.Vector3) => number = () => 0;
  tickDead(dt: number) {
    this.doll?.update(dt);
    const g = this.gunFall;
    if (!g || g.done) return;
    g.v.y -= 9.8 * dt;
    v1.setFromMatrixPosition(this.gun.matrixWorld).addScaledVector(g.v, dt);
    const y = this.floor(v1) + 0.04;
    this.gun.quaternion.slerp(g.to, damp(7, dt));
    if (v1.y < y) {
      v1.y = y;
      g.v.multiplyScalar(0.5).setY(0);
      if (g.v.lengthSq() < 0.01 && this.gun.quaternion.angleTo(g.to) < 0.02) g.done = true;
    }
    this.gun.position.copy(this.root.worldToLocal(v1));
    this.gun.updateMatrixWorld(true);
  }
  dispose() {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    (this.tag?.material as THREE.SpriteMaterial | undefined)?.map?.dispose();
    this.tag?.material.dispose();
  }
}
