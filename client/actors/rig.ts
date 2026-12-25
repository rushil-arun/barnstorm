/** Skeleton helpers for the Mixamo soldier: bind-pose bases, two-bone IK, hand grips, finger curl. */
import * as THREE from 'three';
import type { V3 } from '../../shared/math.ts';
export type Side = 'Left' | 'Right';
export const SIDES: Side[] = ['Left', 'Right'];
/** Hand target: wrist position, finger direction, palm normal, finger curl 0..1 (index finger may differ: trigger). */
export interface Grip {
  p: THREE.Vector3;
  f: THREE.Vector3;
  n: THREE.Vector3;
  curl: number;
  index: number;
}
export const grip = (p: V3, f: V3, n: V3, curl = 0.75, index = curl): Grip => ({
  p: new THREE.Vector3(...p),
  f: new THREE.Vector3(...f).normalize(),
  n: new THREE.Vector3(...n).normalize(),
  curl,
  index,
});
export const lerpGrip = (a: Grip, b: Grip, t: number): Grip => ({
  p: a.p.clone().lerp(b.p, t),
  f: a.f.clone().lerp(b.f, t).normalize(),
  n: a.n.clone().lerp(b.n, t).normalize(),
  curl: a.curl + (b.curl - a.curl) * t,
  index: a.index + (b.index - a.index) * t,
});
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const CURL = [1.0, 1.35, 0.85],
  THUMB = [0.45, 0.75, 0.7];
const TRIGGER = [0.3, 1.9, 1.3]; // straight along the frame, then across the trigger
const v = () => new THREE.Vector3(),
  q = () => new THREE.Quaternion();
const a = v(),
  b = v(),
  c = v(),
  d = v(),
  e = v(),
  t1 = v(),
  t2 = v(),
  t3 = v(),
  target = v(),
  q1 = q(),
  q2 = q(),
  q3 = q(),
  q4 = q(),
  want = q(),
  m1 = new THREE.Matrix4(),
  m2 = new THREE.Matrix4();
export const short = (n: string) => n.replace(/^mixamorig:?/, '');
const posOf = (o: THREE.Object3D, out: THREE.Vector3) => out.setFromMatrixPosition(o.matrixWorld);
/** Rotation whose x axis is f and whose y axis is n made perpendicular to f. */
function basis(f: THREE.Vector3, n: THREE.Vector3, out: THREE.Quaternion) {
  t1.copy(f).normalize();
  t2.copy(n).addScaledVector(t1, -n.dot(t1)).normalize();
  return out.setFromRotationMatrix(m1.makeBasis(t1, t2, t3.crossVectors(t1, t2)));
}
const rotationOf = (m: THREE.Matrix4) => q().setFromRotationMatrix(m1.extractRotation(m));

export class Rig {
  readonly bones: Record<string, THREE.Bone> = {};
  readonly bind: Record<string, THREE.Matrix4> = {}; // bone -> mesh space (centimetres, z up)
  readonly bindQ: Record<string, THREE.Quaternion> = {};
  readonly bindP: Record<string, THREE.Vector3> = {};
  private handBasis: Record<string, THREE.Quaternion> = {};
  private curlAxis: Record<string, THREE.Vector3> = {};
  private spread: Record<string, THREE.Vector3> = {}; // swings an open thumb out of the palm
  readonly skin: THREE.SkinnedMesh;
  constructor(skin: THREE.SkinnedMesh) {
    this.skin = skin;
    skin.skeleton.bones.forEach((bone, i) => {
      const n = short(bone.name);
      this.bones[n] = bone;
      this.bind[n] = skin.skeleton.boneInverses[i].clone().invert();
    });
    for (const [n, bone] of Object.entries(this.bones)) {
      const parent = bone.parent && this.bind[short(bone.parent.name)];
      this.bindP[n] = bone.position.clone();
      this.bindQ[n] = bone.quaternion.clone();
      if (!parent) continue;
      m2.copy(parent).invert().multiply(this.bind[n]).decompose(this.bindP[n], this.bindQ[n], t1);
    }
    // The suit's gauntlets are oversized next to real weapons.
    for (const s of SIDES) this.bones[`${s}Hand`].scale.setScalar(0.86);
    for (const s of SIDES) {
      // T-pose: the palms face the floor
      const hand = `${s}Hand`,
        hp = v().setFromMatrixPosition(this.bind[hand]),
        f = v().setFromMatrixPosition(this.bind[`${hand}Middle1`]).sub(hp).normalize(),
        n = new THREE.Vector3(0, 0, -1);
      this.handBasis[s] = rotationOf(this.bind[hand])
        .invert()
        .multiply(basis(f, n, q()))
        .invert();
      const across = v().crossVectors(f, n).normalize();
      for (const g of FINGERS)
        for (const k of [1, 2, 3]) {
          const name = `${hand}${g}${k}`;
          if (!this.bind[name]) continue;
          const local = rotationOf(this.bind[name]).invert();
          // Fingers close towards the palm; the thumb starts opposite them and closes the other way round.
          this.curlAxis[name] = across
            .clone()
            .multiplyScalar(g === 'Thumb' ? -1 : 1)
            .applyQuaternion(local);
          if (g === 'Thumb' && k === 1) {
            const up = v()
              .setFromMatrixPosition(this.bind[`${hand}Index1`])
              .sub(t1.setFromMatrixPosition(this.bind[`${hand}Pinky1`]));
            this.spread[name] = v().crossVectors(n, up).normalize().applyQuaternion(local);
          }
        }
    }
  }
  toBind(...names: string[]) {
    for (const n of names) this.bones[n].quaternion.copy(this.bindQ[n]);
  }
  poseBind() {
    for (const n of Object.keys(this.bones)) {
      this.bones[n].quaternion.copy(this.bindQ[n]);
      this.bones[n].position.copy(this.bindP[n]);
    }
  }
  /** Parent matrices must be current. */
  setWorldQ(o: THREE.Object3D, world: THREE.Quaternion) {
    o.parent!.matrixWorld.decompose(t1, q3, t2);
    o.quaternion.copy(q3.invert()).multiply(world);
    o.updateWorldMatrix(false, false);
  }
  /** Rotate a bone by a world-space rotation. */
  turn(o: THREE.Object3D, by: THREE.Quaternion) {
    o.matrixWorld.decompose(t1, q2, t2);
    this.setWorldQ(o, q2.premultiply(by));
  }
  /** Two-bone IK in world space; `pole` is the direction the middle joint points. */
  ik(upper: string, lower: string, end: string, to: THREE.Vector3, pole: THREE.Vector3) {
    const A = this.bones[upper],
      B = this.bones[lower],
      C = this.bones[end];
    A.updateWorldMatrix(true, false);
    B.updateWorldMatrix(false, false);
    C.updateWorldMatrix(false, false);
    posOf(A, a);
    posOf(B, b);
    posOf(C, c);
    const l1 = a.distanceTo(b),
      l2 = b.distanceTo(c),
      dir = d.copy(to).sub(a),
      reach = Math.min(dir.length(), (l1 + l2) * 0.998);
    dir.normalize();
    const x = (l1 * l1 - l2 * l2 + reach * reach) / (2 * reach),
      y = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    e.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
    target.copy(a).addScaledVector(dir, reach);
    e.multiplyScalar(y).addScaledVector(dir, x).normalize(); // direction shoulder -> elbow
    this.turn(A, q1.setFromUnitVectors(b.sub(a).normalize(), e));
    B.updateWorldMatrix(false, false);
    C.updateWorldMatrix(false, false);
    posOf(B, b);
    posOf(C, c);
    this.turn(B, q1.setFromUnitVectors(c.sub(b).normalize(), target.sub(b).normalize()));
    C.updateWorldMatrix(false, false);
  }
  /** Reach a hand to a grip expressed in `space`. Fades by `k` from the current pose. */
  hand(s: Side, g: Grip, space: THREE.Matrix4, pole: THREE.Vector3) {
    const arm = `${s}Arm`,
      fore = `${s}ForeArm`,
      hand = `${s}Hand`,
      F = this.bones[fore],
      H = this.bones[hand];
    this.toBind(arm, fore, hand);
    this.ik(arm, fore, hand, v().copy(g.p).applyMatrix4(space), pole);
    basis(a.copy(g.f).transformDirection(space), b.copy(g.n).transformDirection(space), want).multiply(
      this.handBasis[s],
    );
    // Give the forearm half of the wrist's roll so the sleeve never wrings.
    H.matrixWorld.decompose(t1, q4, t2);
    q4.invert().premultiply(want);
    posOf(H, b).sub(posOf(F, a)).normalize();
    const along = q4.x * b.x + q4.y * b.y + q4.z * b.z,
      roll = 2 * Math.atan2(along, q4.w),
      wrapped = Math.atan2(Math.sin(roll), Math.cos(roll));
    this.turn(F, q1.setFromAxisAngle(b, wrapped * 0.5));
    H.updateWorldMatrix(false, false);
    this.setWorldQ(H, want);
    this.curl(s, g.curl, g.index);
  }
  curl(s: Side, k: number, index = k) {
    for (const g of FINGERS)
      for (let j = 0; j < 3; j++) {
        const n = `${s}Hand${g}${j + 1}`,
          bone = this.bones[n];
        if (!bone) continue;
        const amount = g === 'Thumb' ? THUMB[j] * k : g === 'Index' && index !== k ? TRIGGER[j] * index : CURL[j] * k;
        bone.quaternion.copy(this.bindQ[n]).multiply(q1.setFromAxisAngle(this.curlAxis[n], amount));
        if (this.spread[n])
          bone.quaternion.multiply(q1.setFromAxisAngle(this.spread[n], 1.25 * (1 - Math.min(1, k * 1.3))));
      }
  }
}
