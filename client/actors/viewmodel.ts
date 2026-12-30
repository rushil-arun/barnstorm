/** First-person arms and weapon. Lives in env.viewScene; camera space = view space (x right, y up, -z forward). */
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { Assets, Environment, ViewState } from '../api.ts';
import { SLOTS, type WeaponId, heldPose } from '../../shared/combat.ts';
import { clamp } from '../../shared/math.ts';
import { type PropKind, propDef } from '../../shared/props.ts';
import { oneHanded, propGrip } from './grips.ts';
import { type Grip, Rig, SIDES, type Side, grip, lerpGrip, short } from './rig.ts';
import { LONG, type Weapon, weapon } from './weapons.ts';

/** Critically tunable spring; `x` chases `to`. */
class Spring {
  x = 0;
  v = 0;
  to = 0;
  k: number;
  c: number;
  constructor(k: number, c: number) {
    this.k = k;
    this.c = c;
  }
  step(dt: number) {
    const n = Math.max(1, Math.ceil(dt / 0.006)),
      h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += ((this.to - this.x) * this.k - this.v * this.c) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}
interface Pose {
  p: [number, number, number]; // weapon origin in view space
  r: [number, number, number]; // pitch, yaw, roll
}
const HIP: Record<WeaponId, Pose> = {
  rifle: { p: [0.17, -0.17, -0.57], r: [0.07, 0.12, -0.05] },
  shotgun: { p: [0.17, -0.155, -0.42], r: [0.065, 0.12, -0.05] },
  pistol: { p: [0.125, -0.14, -0.47], r: [0.05, 0.1, -0.03] },
  hatchet: { p: [0.2, -0.2, -0.45], r: [0.12, 0.75, 0.22] },
  grenade: { p: [0.2, -0.15, -0.5], r: [-0.2, 0.5, -0.14] },
  smg: { p: [0.15, -0.13, -0.47], r: [0.05, 0.1, -0.04] },
};
const ADS_Z: Record<WeaponId, number> = {
  rifle: -0.4,
  shotgun: -0.22,
  pistol: -0.46,
  hatchet: -0.45,
  grenade: -0.43,
  smg: -0.34,
};
const KICK: Record<WeaponId, { z: number; pitch: number; roll: number }> = {
  rifle: { z: 2.1, pitch: 3.6, roll: 1 },
  shotgun: { z: 3.6, pitch: 8, roll: 1.6 },
  pistol: { z: 1.4, pitch: 6.5, roll: 1 },
  hatchet: { z: 0, pitch: 0, roll: 0 },
  grenade: { z: 0, pitch: 0, roll: 0 },
  smg: { z: 0.9, pitch: 1.6, roll: 0.8 },
};
const ease = (t: number) => t * t * (3 - 2 * t);
/** 0→1→0 over [a,b] with smooth ramps of length r. */
const window01 = (t: number, a: number, b: number, r: number) =>
  ease(clamp((t - a) / r, 0, 1)) * (1 - ease(clamp((t - b + r) / r, 0, 1)));
const SHOULDER: Record<Side, THREE.Vector3> = {
  Left: new THREE.Vector3(-0.2, -0.3, -0.1),
  Right: new THREE.Vector3(0.23, -0.29, 0.1),
};
/** Which way each forearm runs from the hand, in view space: out of the picture, clear of the weapon and its sights. */
const ELBOW: Partial<Record<WeaponId, Partial<Record<Side, [number, number, number]>>>> = {
  shotgun: { Left: [-0.8, -0.36, 0.45] },
  pistol: { Left: [-0.5, -0.75, 0.55], Right: [0.5, -0.75, 0.55] },
  smg: { Left: [-0.75, -0.5, 0.45] },
};
const m4 = new THREE.Matrix4(),
  m4b = new THREE.Matrix4(),
  v1 = new THREE.Vector3(),
  v2 = new THREE.Vector3(),
  q1 = new THREE.Quaternion(),
  q2 = new THREE.Quaternion(),
  one = new THREE.Vector3(1, 1, 1),
  held = new THREE.Object3D();
const inView = (k: PropKind) => propDef(k).h[0] <= 0.42 && propDef(k).h[1] <= 0.3;

export class ViewModel {
  readonly root = new THREE.Group();
  private gun = new THREE.Group(); // animated weapon frame
  private guns = new Map<WeaponId, Weapon>();
  private cur: Weapon;
  private rig: Rig | null = null;
  private armsRoot: THREE.Object3D | null = null;
  private boot = new THREE.Group();
  private env: Environment;
  private z = new Spring(320, 24);
  private pitch = new Spring(260, 20);
  private roll = new Spring(220, 18);
  private swayX = new Spring(140, 17);
  private swayY = new Spring(140, 17);
  private bounce = new Spring(170, 15);
  private sprint = new Spring(90, 17);
  private carry = new Spring(130, 20);
  private tilt = new Spring(90, 14);
  private bob = 0;
  private bobAmp = 0;
  private time = 0;
  private fired = 9;
  private swing = 9;
  private thrown = 9;
  private kicked = 9;
  private lastHeld: PropKind | null = null;
  private wasGrounded = true;
  private lastVelY = 0;
  visible = true;
  /** 0..1: how far the carried prop has moved from its simulated pose up into view. */
  lift = 0;
  private handP = new THREE.Vector3(); // that place, relative to the world camera
  private handQ = new THREE.Quaternion();

  constructor(env: Environment, A: Assets) {
    this.env = env;
    for (const id of SLOTS) {
      const w = weapon(A, id);
      w.root.visible = false;
      w.root.traverse(o => (o.frustumCulled = false));
      this.guns.set(id, w);
      this.gun.add(w.root);
    }
    this.cur = this.guns.get('rifle')!;
    this.root.add(this.gun, this.handle, ...SIDES.map(s => this.sleeves[s]));
    for (const s of SIDES) this.sleeves[s].castShadow = this.sleeves[s].receiveShadow = true;
    this.buildArms(A);
    env.viewScene.add(this.root);
  }
  private buildArms(A: Assets) {
    let src: THREE.Group;
    try {
      src = A.gltf('soldier').scene;
    } catch {
      return; // the character file is optional in a fresh public checkout
    }
    const body = SkeletonUtils.clone(src),
      skins: THREE.SkinnedMesh[] = [];
    body.traverse(o => (o as THREE.SkinnedMesh).isSkinnedMesh && skins.push(o as THREE.SkinnedMesh));
    const skin = skins.find(s => /Mesh/i.test(s.name)) ?? skins[0];
    for (const s of skins) if (s !== skin) s.removeFromParent();
    skin.geometry = onlyBones(
      skin,
      n => /(Left|Right)(ForeArm|Hand)/.test(n),
      0.3,
      n => /(Left|Right)Arm/.test(n),
    );
    skin.frustumCulled = false;
    skin.castShadow = skin.receiveShadow = true;
    skin.material = (skin.material as THREE.MeshStandardMaterial).clone();
    (skin.material as THREE.MeshStandardMaterial).color.set('#a89c84');
    (skin.material as THREE.MeshStandardMaterial).roughness = 0.92;
    (skin.material as THREE.MeshStandardMaterial).metalness = 0;
    this.rig = new Rig(skin);
    this.rig.poseBind();
    slim(this.rig);
    for (const s of SIDES) {
      // slimmer cuffs, so they never hide the weapon
      this.rig.bones[`${s}ForeArm`].scale.setScalar(0.84);
      this.rig.bones[`${s}Hand`].scale.setScalar(1.02);
    }
    body.rotation.set(0, 0, 0);
    this.armsRoot = body;
    this.root.add(body);
    // Boot for the kick: the lower right leg of the same mesh.
    const leg = SkeletonUtils.clone(src),
      ls: THREE.SkinnedMesh[] = [];
    leg.traverse(o => (o as THREE.SkinnedMesh).isSkinnedMesh && ls.push(o as THREE.SkinnedMesh));
    const lm = ls.find(s => s.name === skin.name)!;
    for (const s of ls) if (s !== lm) s.removeFromParent();
    lm.geometry = onlyBones(lm, n => /Right(UpLeg|Leg|Foot|Toe)/.test(n));
    lm.frustumCulled = false;
    this.bootRig = new Rig(lm);
    this.bootRig.poseBind();
    this.boot.add(leg);
    this.boot.visible = false;
    this.root.add(this.boot);
  }
  private bootRig: Rig | null = null;
  private handle = trolley();
  private hang = new Spring(150, 21);
  private sleeves: Record<Side, THREE.Mesh> = { Left: sleeveMesh(), Right: sleeveMesh() };
  /** Draw everything once at no visible size, so the first swap, kick or zip never waits for a shader. */
  warm(on: boolean) {
    for (const w of this.guns.values()) w.root.visible = on || w === this.cur;
    this.boot.visible = this.handle.visible = on;
    this.root.scale.setScalar(on ? 1e-5 : 1);
  }

  fire(w: WeaponId) {
    const k = KICK[w];
    this.z.v += k.z;
    this.pitch.v += k.pitch;
    this.roll.v += (Math.random() - 0.5) * k.roll * 4;
    this.fired = 0;
    if (w === 'hatchet') this.swing = 0;
    if (w === 'grenade') this.thrown = 0;
  }
  throwProp() {
    this.thrown = 0;
  }
  kick() {
    this.kicked = 0;
  }
  /** Muzzle of the current weapon in world space, corrected for the two cameras' different field of view. */
  muzzleWorld(out: THREE.Vector3) {
    this.gun.updateWorldMatrix(true, false);
    out.copy(this.cur.muzzle).applyMatrix4(this.gun.matrixWorld);
    out.applyMatrix4(m4.copy(this.env.viewCamera.matrixWorld).invert());
    const k = this.fovRatio();
    out.x *= k;
    out.y *= k;
    return out.applyMatrix4(this.env.camera.matrixWorld);
  }
  /** Small props are carried below the picture in the simulation; draw them where the hands can be seen. */
  private raise(s: ViewState, dt: number, x: number, y: number) {
    const up = !!s.held && inView(s.held);
    this.lift = clamp(this.lift + (up ? dt / 0.2 : -dt / 0.16), 0, 1);
    const kind = s.held ?? this.lastHeld;
    if (!kind || !inView(kind)) return void (this.lift = 0);
    const [, h, z] = propDef(kind).h,
      near = 0.42,
      edge = Math.tan((this.env.camera.getEffectiveFOV() * Math.PI) / 360) * near; // bottom of the picture
    this.handP.set(
      oneHanded(kind) ? x + 0.07 : x,
      // the top third shows, or most of a small thing, and never rises to the crosshair
      Math.min(oneHanded(kind) ? h * 0.8 - edge : -edge - h / 3, -0.16 * (near + 2 * z) - h) + y,
      -near - z - (this.thrown < 0.3 ? window01(this.thrown / 0.3, 0, 1, 0.45) * 0.3 : 0),
    );
    this.handQ.setFromAxisAngle(X, 0.1);
    if (kind === 'shovel') return this.digging(s.using, x, y);
    if (s.using > 0) {
      // Up to the mouth, just below the picture's centre, with a small dip for every bite.
      const t = ease(clamp(s.using / 0.18, 0, 1)),
        bite = Math.max(0, Math.sin(s.using * Math.PI * 6)) * t;
      this.handP.y += t * (0.07 + 0.012 * bite);
      this.handP.z += t * (0.1 + 0.03 * bite);
      this.handQ.setFromAxisAngle(X, 0.1 + 0.5 * t + 0.15 * bite);
    }
  }
  /** Carried across the body with the blade ahead; a scoop is a thrust, a heave on the handle and a toss to the side. */
  private digging(using: number, x: number, y: number) {
    const push = window01(using, 0.02, 0.5, 0.2),
      heave = window01(using, 0.36, 0.86, 0.2),
      toss = window01(using, 0.6, 1, 0.18);
    this.handP.set(0.06 + x + toss * 0.1, -0.27 + y - push * 0.16 + heave * 0.05, -0.62 - push * 0.26);
    this.handQ
      .setFromAxisAngle(Y, 0.42 - 0.3 * push - toss * 0.55)
      .multiply(q2.setFromAxisAngle(X, 0.12 - push * 0.42 + heave * 0.42))
      .multiply(q2.setFromAxisAngle(Z, 0.12 - toss * 1.1));
  }
  /** Moves a prop from its simulated pose towards the hands. */
  inHand(o: THREE.Object3D) {
    if (!this.lift) return;
    const k = ease(this.lift),
      cam = this.env.camera;
    o.position.lerp(v1.copy(this.handP).applyMatrix4(cam.matrixWorld), k);
    o.quaternion.slerp(q1.setFromRotationMatrix(cam.matrixWorld).multiply(this.handQ), k);
  }
  private fovRatio() {
    const t = (c: THREE.PerspectiveCamera) => Math.tan((c.getEffectiveFOV() * Math.PI) / 360);
    return t(this.env.camera) / t(this.env.viewCamera);
  }

  update(s: ViewState, dt: number) {
    this.root.visible = this.visible;
    if (!this.visible) return;
    this.root.matrixAutoUpdate = true;
    this.env.viewCamera.matrixWorld.decompose(this.root.position, this.root.quaternion, v1);
    this.time += dt;
    this.fired += dt;
    this.swing += dt;
    this.thrown += dt;
    this.kicked += dt;
    const next = this.guns.get(s.weapon)!;
    if (next !== this.cur) {
      this.cur.root.visible = false;
      this.cur = next;
    }
    const w = this.cur,
      ads = ease(s.ads),
      free = 1 - 0.86 * ads,
      busy = !!s.held || s.climbing;
    this.hang.to = s.zip ? 1 : 0;
    const hang = clamp(this.hang.step(dt), 0, 1);
    if (s.held) this.lastHeld = s.held;
    this.carry.to = busy ? 1 : 0;
    const carry = clamp(this.carry.step(dt), 0, 1);
    // ---- inertia
    this.swayX.to = clamp(-s.lookDX * 2.2, -0.09, 0.09);
    this.swayY.to = clamp(s.lookDY * 2.2, -0.07, 0.07);
    const sx = this.swayX.step(dt) * free,
      sy = this.swayY.step(dt) * free;
    if (s.grounded && !this.wasGrounded) this.bounce.v -= clamp(-this.lastVelY * 0.09, 0.15, 1.1);
    if (!s.grounded && this.wasGrounded && s.velY > 2) this.bounce.v -= 0.25;
    this.wasGrounded = s.grounded;
    this.lastVelY = s.velY;
    this.bounce.to = s.grounded ? 0 : clamp(-s.velY * 0.004, -0.02, 0.03);
    const bounce = this.bounce.step(dt);
    this.sprint.to = s.sprint && !busy && !s.zip && s.reload <= 0 && this.fired > 0.35 && s.ads < 0.1 ? 1 : 0;
    const sprint = clamp(this.sprint.step(dt), 0, 1.1);
    const moving = s.grounded ? clamp(s.speed / 5, 0, 1.5) : 0;
    this.bobAmp += (moving - this.bobAmp) * Math.min(1, dt * 9);
    this.bob += dt * (s.sprint ? 11.4 : s.crouch ? 6.6 : 9.2);
    const amp = this.bobAmp * free,
      bx = Math.cos(this.bob) * 0.0065 * amp * (1 + sprint),
      by = -Math.abs(Math.sin(this.bob)) * 0.0075 * amp * (1 + 0.8 * sprint) + 0.004 * amp,
      breathe = Math.sin(this.time * 1.5) * 0.0017 * (1 - 0.75 * ads);
    this.raise(s, dt, bx * 0.8 + sx * 0.25, by * 0.8 + breathe + bounce * 0.12 + sy * 0.2);
    // ---- weapon frame
    const hip = HIP[w.id],
      rec = this.z.step(dt),
      rp = this.pitch.step(dt),
      rr = this.roll.step(dt),
      swap = clamp(s.swap / 0.35, 0, 1),
      raise = ease(1 - swap),
      down = 1 - raise;
    let px = THREE.MathUtils.lerp(hip.p[0], -w.sight.x, ads) + bx + sx * 0.35,
      py = THREE.MathUtils.lerp(hip.p[1], -w.sight.y, ads) + by + breathe + bounce * 0.16 + sy * 0.3,
      pz = THREE.MathUtils.lerp(hip.p[2], ADS_Z[w.id], ads) + rec * (0.35 - 0.12 * ads),
      ex = hip.r[0] * (1 - ads) + rp * (0.22 - 0.17 * ads) + sy * 0.9 - bounce * 0.12,
      ey = hip.r[1] * (1 - ads) + sx * 1.1 - bx * 0.6,
      ez = hip.r[2] * (1 - ads) + rr * 0.1 + sx * 0.9 + bx * 1.4;
    if (s.crouch) {
      ez += 0.07 * (1 - ads);
      py -= 0.006 * (1 - ads);
    }
    const long = LONG.has(w.id);
    if (sprint > 0.001) {
      px += sprint * (long ? -0.05 : 0.01);
      py += sprint * (long ? -0.045 : -0.05);
      pz += sprint * 0.05;
      ex += sprint * (long ? -0.32 : -0.55);
      ey += sprint * (long ? 0.72 : 0.18);
      ez += sprint * (long ? 0.12 : 0.05);
    }
    py -= down * 0.3 + carry * 0.42;
    ex -= down * 0.75 + carry * 0.5;
    ez += down * 0.35;
    px += hang * 0.05;
    py -= hang * 0.07;
    ex -= hang * 0.42;
    ey += hang * 0.12;
    ez -= hang * 0.3;
    const right = { g: w.right },
      left: { g: Grip | null } = { g: w.id === 'hatchet' || w.id === 'grenade' ? null : w.left };
    // ---- reload
    const t = s.reload > 0 && s.reloadTotal > 0 ? clamp(1 - s.reload / s.reloadTotal, 0, 1) : -1;
    this.tilt.to = t >= 0 && t < 0.86 ? 1 : 0;
    const tilt = this.tilt.step(dt);
    if (w.id !== 'shotgun') {
      // Cant the magazine well towards the left hand, then level out to work the bolt.
      const bolt = w.id === 'rifle' ? window01(t, 0.6, 1, 0.12) : 0;
      ez -= tilt * (0.5 - 0.62 * bolt);
      ex += tilt * (0.3 - 0.2 * bolt);
      px -= tilt * 0.05;
      py += tilt * (w.id === 'rifle' ? 0.13 : 0.07);
      pz -= tilt * (w.id === 'rifle' ? 0.12 : 0);
    } else {
      ex += tilt * 0.26;
      py += tilt * 0.015;
      pz += tilt * 0.02;
      ez -= tilt * 0.16;
    }
    this.animateParts(w, t, left, right);
    // ---- melee and throws
    if (w.id === 'hatchet' && this.swing < 0.5) {
      const u = this.swing / 0.5,
        back = window01(u, 0, 0.3, 0.14),
        hit = window01(u, 0.16, 0.95, 0.2);
      ex += back * 0.75 - hit * 1.5;
      ey += back * -0.3 + hit * 0.75;
      ez += back * -0.35 + hit * 0.7;
      px += -hit * 0.24 + back * 0.03;
      py += back * 0.13 + hit * 0.02;
      pz -= hit * 0.17;
    }
    if (w.id === 'grenade' && this.thrown < 0.7) {
      const u = this.thrown / 0.7,
        back = window01(u, 0, 0.3, 0.13),
        go = window01(u, 0.2, 0.75, 0.16);
      ex += back * 0.9 - go * 1.1;
      py += back * 0.2 + go * 0.16;
      pz += back * 0.12 - go * 0.24;
      px -= go * 0.09;
    }
    this.gun.position.set(px, py, pz);
    this.gun.rotation.set(ex, ey, ez, 'YXZ');
    const scoped = w.id === 'rifle' && ads > 0.93,
      thrownAway = w.id === 'grenade' && this.thrown > 0.18 && this.thrown < 0.72;
    w.root.visible = !scoped && carry < 0.97 && !thrownAway;
    if (this.armsRoot) this.armsRoot.visible = !scoped;
    // ---- hands
    if (this.rig) {
      this.root.updateMatrixWorld(true);
      const R = this.gripWorld(right.g, this.gun.matrixWorld),
        idle = grip([-0.24, -0.46, -0.24], [0.15, 0.25, -1], [0.6, -0.5, 0], 0.35),
        L = left.g ? this.gripWorld(left.g, this.gun.matrixWorld) : this.gripWorld(idle, this.root.matrixWorld);
      let rg = R,
        lg = L;
      this.handle.visible = hang > 0.02;
      if (hang > 0.02) {
        const swing = Math.sin(this.time * 2.1) * 0.006;
        this.handle.position.set(-0.1 + swing + sx * 0.2, 0.1 + (1 - hang) * 0.25 + by, -0.4);
        const h = this.handle.position;
        lg = lerpGrip(
          L,
          this.gripWorld(grip([h.x, h.y - 0.078, h.z + 0.036], [0, 1, -0.12], [0, 0, -1], 0.95), this.root.matrixWorld),
          hang,
        );
      }
      if (carry > 0.01) {
        const c = this.carryGrips(s);
        rg = lerpGrip(R, this.gripWorld(c.Right, this.root.matrixWorld), carry);
        lg = lerpGrip(L, this.gripWorld(c.Left, this.root.matrixWorld), carry);
      }
      this.poseArms({ Left: lg, Right: rg }, sx, bounce, (1 - carry) * (1 - hang));
    }
    this.animateKick();
  }
  /** Hands on whatever is being carried, or on ladder rungs. */
  private carryGrips(s: ViewState): Record<Side, Grip> {
    if (s.climbing) {
      const step = Math.sin(this.time * 7) * clamp(Math.abs(s.velY) / 3, 0, 1);
      return {
        Left: grip([-0.19, -0.06 + step * 0.16, -0.42], [0, 1, -0.45], [0.1, -0.2, -1], 0.85),
        Right: grip([0.19, -0.06 - step * 0.16, -0.42], [0, 1, -0.45], [-0.1, -0.2, -1], 0.85),
      };
    }
    const kind = s.held ?? this.lastHeld ?? 'crate',
      cam = this.env.camera;
    // Prop pose relative to the camera, in the world camera's space.
    v1.setFromMatrixColumn(cam.matrixWorld, 2);
    const yaw = Math.atan2(v1.x, v1.z),
      pitch = Math.asin(clamp(-v1.y, -1, 1)),
      eye = v2.setFromMatrixPosition(cam.matrixWorld),
      h = s.crouch ? 1.15 : 1.8,
      pose = heldPose(kind, { p: [eye.x, eye.y + 0.14 - h, eye.z], h }, yaw, pitch);
    held.position.set(...pose.p);
    held.quaternion.set(...pose.q);
    this.inHand(held);
    m4.compose(held.position, held.quaternion, one).premultiply(m4b.copy(cam.matrixWorld).invert());
    const k = 1 / this.fovRatio(),
      out = {} as Record<Side, Grip>;
    for (const side of SIDES) {
      const at = propGrip(kind, side);
      if (inView(kind) && !oneHanded(kind) && kind !== 'shovel') at.p.y += propDef(kind).h[1] * 0.75 * ease(this.lift); // up to where they show
      const g = this.gripWorld(at, m4);
      g.p.x *= k;
      g.p.y *= k;
      if (this.thrown < 0.3 && !this.lift) g.p.z -= window01(this.thrown / 0.3, 0, 1, 0.45) * 0.3;
      out[side] = g;
    }
    return out;
  }
  private gripWorld(g: Grip, m: THREE.Matrix4): Grip {
    return {
      p: g.p.clone().applyMatrix4(m),
      f: g.f.clone().transformDirection(m),
      n: g.n.clone().transformDirection(m),
      curl: g.curl,
      index: g.index,
    };
  }
  /** `aim` (0..1) sends the forearms along ELBOW instead of letting the shoulders decide. */
  private poseArms(g: Record<Side, Grip>, sx: number, bounce: number, aim: number) {
    const rig = this.rig!;
    for (const s of SIDES) {
      const arm = rig.bones[`${s}Arm`],
        at = SHOULDER[s]
          .clone()
          .add(v1.set(sx * 0.2, bounce * 0.1, 0))
          .applyMatrix4(this.root.matrixWorld);
      // Reach further by letting the unseen shoulder move forward.
      const gap = g[s].p.distanceTo(at) - (this.cur.id === 'rifle' ? 0.4 + 0.1 * aim : 0.4); // the rifle's fore-end wants a nearly straight arm
      if (gap > 0) at.lerp(g[s].p, clamp(gap / g[s].p.distanceTo(at), 0, 0.6));
      const out = s === 'Left' ? -1 : 1,
        pole = v2
          .set(out * 0.58, -1, 0.15)
          .transformDirection(this.root.matrixWorld)
          .clone();
      const way = ELBOW[this.cur.id]?.[s];
      if (way && aim > 0) {
        const elbow = new THREE.Vector3(...way).setLength(0.24),
          up = elbow.clone().add(v1.set(out * 0.05, 0.02, 0.27)); // wrist -> elbow -> shoulder
        at.lerp(up.applyQuaternion(this.root.quaternion).add(g[s].p), aim);
        pole.lerp(elbow.applyQuaternion(this.root.quaternion).normalize(), aim);
      }
      arm.parent!.updateWorldMatrix(true, false);
      arm.position.copy(arm.parent!.worldToLocal(at));
      arm.updateWorldMatrix(false, true);
      rig.hand(s, g[s], IDENTITY, pole);
      // The rest of the arm, running out of the picture behind the camera.
      const away = v1
        .copy(SHOULDER[s])
        .add(v2.set(s === 'Left' ? -0.12 : 0.12, -0.5, 0.35))
        .applyMatrix4(this.root.matrixWorld)
        .sub(at);
      const elbow = v2.setFromMatrixPosition(rig.bones[`${s}ForeArm`].matrixWorld),
        m = this.sleeves[s],
        from = elbow.clone().lerp(g[s].p, 0.22); // starts inside the cuff
      away.add(at).sub(from);
      m.position.copy(this.root.worldToLocal(from));
      m.quaternion.setFromUnitVectors(Y, away.clone().normalize());
      m.quaternion.premultiply(q1.copy(this.root.quaternion).invert());
      m.scale.set(0.047, away.length(), 0.047);
    }
  }
  private animateParts(w: Weapon, t: number, left: { g: Grip | null }, right: { g: Grip }) {
    const P = w.parts;
    if (w.id === 'rifle') {
      const cyc = window01(this.fired / 0.17, 0.05, 0.85, 0.3),
        rack = window01(t, 0.68, 0.92, 0.08);
      P.bolt.position.z = Math.max(cyc * 0.055, rack * 0.075);
      const out = t < 0 ? 0 : window01(t, 0.14, 0.6, 0.16);
      P.mag.position.set(-0.015 * out, -0.24 * out, 0.07 * out);
      P.mag.rotation.x = 0.5 * out;
      P.mag.visible = !(t > 0.32 && t < 0.4);
      if (t >= 0) {
        const magGrip = grip([-0.02, -0.1, 0.26], [0.25, 0.75, -0.6], [0.35, 0.25, -1], 0.6);
        magGrip.p.add(P.mag.position);
        const boltGrip = grip([0.075, -0.045, 0.3], [-0.35, 0.55, -0.75], [-0.75, 0.3, -0.5], 0.7);
        boltGrip.p.z += rack * 0.075;
        left.g = lerpGrip(w.left, magGrip, window01(t, 0.02, 0.68, 0.12));
        right.g = lerpGrip(w.right, boltGrip, window01(t, 0.6, 0.98, 0.09));
      }
    } else if (w.id === 'pistol') {
      const cyc = window01(this.fired / 0.11, 0, 0.9, 0.3),
        rack = window01(t, 0.72, 0.92, 0.08);
      P.slide.position.z = Math.max(cyc * 0.032, rack * 0.034);
      const out = t < 0 ? 0 : window01(t, 0.12, 0.6, 0.18);
      P.mag.position.set(0, -0.25 * out, 0.06 * out);
      P.mag.visible = !(t > 0.33 && t < 0.38);
      if (t >= 0) {
        const m = grip([-0.02, -0.115, 0.075], [0.25, 0.8, -0.5], [0.4, 0.2, -1], 0.55);
        m.p.add(P.mag.position);
        const r = grip([-0.045, 0.1, 0.07], [0.5, -0.05, -0.85], [0.5, -0.85, 0], 0.6);
        r.p.z += rack * 0.034;
        left.g = lerpGrip(lerpGrip(w.left, m, window01(t, 0.02, 0.68, 0.12)), r, window01(t, 0.64, 0.98, 0.08));
      }
    } else if (w.id === 'smg') {
      const out = t < 0 ? 0 : window01(t, 0.12, 0.72, 0.18);
      P.mag.position.set(0, -0.3 * out, 0.05 * out);
      P.mag.visible = !(t > 0.38 && t < 0.44);
      if (t >= 0) {
        const m = grip([-0.03, -0.2, -0.05], [0.3, 0.6, -0.7], [0.8, 0.2, -0.6], 0.7);
        m.p.add(P.mag.position);
        left.g = lerpGrip(w.left, m, window01(t, 0.02, 0.9, 0.12));
      }
    } else if (w.id === 'shotgun') {
      const open = t < 0 ? 0 : window01(t, 0.06, 0.86, 0.12);
      P.hinge.rotation.x = -open * 0.62;
      if (t >= 0) {
        const shell = grip([-0.06, 0.0, 0.06], [0.45, -0.1, -0.85], [0.4, -0.9, 0.1], 0.6),
          pocket = grip([-0.12, -0.4, 0.2], [0.2, -0.6, -0.6], [0.6, -0.3, 0], 0.6);
        // follow the forend while it drops
        const f = w.left.p.clone().sub(P.hinge.position).applyAxisAngle(X, P.hinge.rotation.x).add(P.hinge.position);
        const fore: Grip = { ...w.left, p: f };
        left.g = lerpGrip(lerpGrip(fore, pocket, window01(t, 0.2, 0.46, 0.13)), shell, window01(t, 0.4, 0.72, 0.1));
      }
    }
  }
  private animateKick() {
    const u = this.kicked / 0.42,
      b = this.bootRig;
    this.boot.visible = u < 1 && !!b;
    if (!b || u >= 1) return;
    const k = window01(u, 0, 1, 0.42),
      hip = v1.set(0.13, -0.72, 0.05).applyMatrix4(this.root.matrixWorld).clone(),
      foot = new THREE.Vector3(0.05, -0.95 + 0.62 * k, -0.2 - 0.62 * k).applyMatrix4(this.root.matrixWorld);
    const up = b.bones.RightUpLeg;
    up.parent!.updateWorldMatrix(true, false);
    b.toBind('RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase');
    up.position.copy(up.parent!.worldToLocal(hip));
    b.ik('RightUpLeg', 'RightLeg', 'RightFoot', foot, v2.set(0, 1, -0.3).transformDirection(this.root.matrixWorld));
  }
}
/** Takes the flare out of the suit's cuffs: forearm cloth is drawn in towards the bone, down to a tapered tube. */
function slim(rig: Rig) {
  const g = rig.skin.geometry,
    pos = (g.attributes.position = g.attributes.position.clone()),
    names = rig.skin.skeleton.bones.map(b => short(b.name)),
    toBind = rig.skin.bindMatrix,
    back = toBind.clone().invert(),
    p = new THREE.Vector3(),
    on = new THREE.Vector3();
  for (const s of SIDES) {
    const a = new THREE.Vector3().setFromMatrixPosition(rig.bind[`${s}ForeArm`]),
      axis = new THREE.Vector3().setFromMatrixPosition(rig.bind[`${s}Hand`]).sub(a),
      len = axis.length();
    axis.normalize();
    for (let i = 0; i < pos.count; i++) {
      let k = 0;
      for (let c = 0; c < 4; c++)
        if (new RegExp(`^${s}(Arm|ForeArm)$`).test(names[g.attributes.skinIndex.getComponent(i, c)]))
          k += g.attributes.skinWeight.getComponent(i, c);
      if (!k) continue;
      p.fromBufferAttribute(pos, i).applyMatrix4(toBind);
      const t = p.clone().sub(a).dot(axis);
      on.copy(a).addScaledVector(axis, t);
      const r = p.distanceTo(on),
        R = len * (0.225 - 0.09 * clamp(t / len, 0, 1));
      if (r < 1e-6) continue;
      p.sub(on)
        .multiplyScalar(1 + k * ((R * Math.tanh(r / R)) / r - 1))
        .add(on)
        .applyMatrix4(back);
      pos.setXYZ(i, p.x, p.y, p.z);
    }
  }
}
/** Unit-long tapered arm along +y with a rounded start. */
function sleeveMesh() {
  const pts = [0, 0.5, 0.8, 0.95, 1].map((r, i) => new THREE.Vector2(r, i * 0.02));
  pts.push(new THREE.Vector2(1.15, 0.45), new THREE.Vector2(1.35, 1));
  return new THREE.Mesh(
    new THREE.LatheGeometry(pts, 20),
    new THREE.MeshStandardMaterial({ color: '#34382c', roughness: 0.95, side: THREE.DoubleSide }),
  );
}
/** Zip handle: a rubber grip hung from two steel links. */
function trolley() {
  const g = new THREE.Group(),
    rubber = new THREE.MeshStandardMaterial({ color: '#161616', roughness: 0.8 }),
    metal = new THREE.MeshStandardMaterial({ color: '#8d9196', roughness: 0.35, metalness: 1 }),
    bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.0125, 0.13, 6, 16), rubber);
  bar.rotation.z = Math.PI / 2;
  g.add(bar);
  for (const s of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 20), metal);
    cap.rotation.z = Math.PI / 2;
    cap.position.x = s * 0.066;
    const link = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.34, 10), metal);
    link.position.set(s * 0.036, 0.168, 0);
    link.rotation.z = s * 0.19;
    g.add(cap, link);
  }
  g.traverse(o => {
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
  });
  g.visible = false;
  return g;
}
const Y = new THREE.Vector3(0, 1, 0),
  IDENTITY = new THREE.Matrix4(),
  X = new THREE.Vector3(1, 0, 0),
  Z = new THREE.Vector3(0, 0, 1);
/** Copy of a skinned geometry that keeps triangles held at least `min` by `keep` bones and otherwise only by `also` bones. */
export function onlyBones(
  skin: THREE.SkinnedMesh,
  keep: (bone: string) => boolean,
  min = 0.97,
  also: (bone: string) => boolean = () => false,
) {
  const g = skin.geometry,
    ix = g.index!,
    si = g.attributes.skinIndex,
    sw = g.attributes.skinWeight,
    kept = skin.skeleton.bones.map(b => keep(b.name)),
    fine = skin.skeleton.bones.map(b => keep(b.name) || also(b.name)),
    out: number[] = [];
  const owned = (i: number) => {
    let k = 0,
      f = 0;
    for (let c = 0; c < 4; c++) {
      const w = sw.getComponent(i, c),
        b = si.getComponent(i, c);
      if (kept[b]) k += w;
      if (fine[b]) f += w;
    }
    return k >= min && f > 0.97; // anything shared with the hidden torso would stretch
  };
  for (let i = 0; i < ix.count; i += 3) {
    const t = [ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)];
    if (t.every(owned)) out.push(...t);
  }
  const r = g.clone();
  r.setIndex(out);
  return r;
}
