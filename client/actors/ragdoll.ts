/** Small Verlet ragdoll: a dozen joints held apart by sticks, mapped back onto the skeleton. */
import * as THREE from 'three';
import type { Rig } from './rig.ts';
const JOINTS = {
  Hips: 0.13,
  Spine2: 0.15,
  Neck: 0.09,
  Head: 0.11,
  LeftArm: 0.08,
  RightArm: 0.08,
  LeftForeArm: 0.05,
  RightForeArm: 0.05,
  LeftHand: 0.04,
  RightHand: 0.04,
  LeftUpLeg: 0.1,
  RightUpLeg: 0.1,
  LeftLeg: 0.07,
  RightLeg: 0.07,
  LeftFoot: 0.07,
  RightFoot: 0.07,
};
type Joint = keyof typeof JOINTS;
const NAMES = Object.keys(JOINTS) as Joint[];
// [a, b, slack]: slack < 1 lets the pair close to that fraction of its length (bending), 1 = rigid
const STICKS: [Joint, Joint, number][] = [
  ['Hips', 'Spine2', 1],
  ['Spine2', 'Neck', 1],
  ['Neck', 'Head', 1],
  ['Spine2', 'Head', 0.86],
  ['LeftArm', 'RightArm', 1],
  ['Spine2', 'LeftArm', 1],
  ['Spine2', 'RightArm', 1],
  ['Neck', 'LeftArm', 1],
  ['Neck', 'RightArm', 1],
  ['Hips', 'LeftUpLeg', 1],
  ['Hips', 'RightUpLeg', 1],
  ['LeftUpLeg', 'RightUpLeg', 1],
  ['LeftUpLeg', 'Spine2', 0.93],
  ['RightUpLeg', 'Spine2', 0.93],
  ['LeftUpLeg', 'LeftArm', 0.8],
  ['RightUpLeg', 'RightArm', 0.8],
  ['LeftUpLeg', 'RightArm', 0.85],
  ['RightUpLeg', 'LeftArm', 0.85],
  ['LeftArm', 'LeftForeArm', 1],
  ['LeftForeArm', 'LeftHand', 1],
  ['LeftArm', 'LeftHand', 0.45],
  ['RightArm', 'RightForeArm', 1],
  ['RightForeArm', 'RightHand', 1],
  ['RightArm', 'RightHand', 0.45],
  ['LeftUpLeg', 'LeftLeg', 1],
  ['LeftLeg', 'LeftFoot', 1],
  ['LeftUpLeg', 'LeftFoot', 0.55],
  ['RightUpLeg', 'RightLeg', 1],
  ['RightLeg', 'RightFoot', 1],
  ['RightUpLeg', 'RightFoot', 0.55],
  ['Hips', 'LeftFoot', 0.5],
  ['Hips', 'RightFoot', 0.5],
  ['LeftLeg', 'RightLeg', 0.6],
  ['LeftHand', 'Spine2', 0.4],
  ['RightHand', 'Spine2', 0.4],
];
const LIMBS: [Joint, Joint][] = [
  ['Neck', 'Head'],
  ['LeftArm', 'LeftForeArm'],
  ['LeftForeArm', 'LeftHand'],
  ['RightArm', 'RightForeArm'],
  ['RightForeArm', 'RightHand'],
  ['LeftUpLeg', 'LeftLeg'],
  ['LeftLeg', 'LeftFoot'],
  ['RightUpLeg', 'RightLeg'],
  ['RightLeg', 'RightFoot'],
];
const H = 1 / 120;
export class Ragdoll {
  private p = {} as Record<Joint, THREE.Vector3>;
  private o = {} as Record<Joint, THREE.Vector3>;
  private len: number[] = [];
  private q0: Record<string, THREE.Quaternion> = {};
  private dir0 = new Map<Joint, THREE.Vector3>();
  private hips0: THREE.Quaternion;
  private chest0: THREE.Quaternion;
  private acc = 0;
  private age = 0;
  private rig: Rig;
  private floor: (p: THREE.Vector3) => number;
  constructor(rig: Rig, vel: THREE.Vector3, push: THREE.Vector3, floor: (p: THREE.Vector3) => number) {
    this.rig = rig;
    this.floor = floor;
    for (const n of NAMES) {
      const p = new THREE.Vector3().setFromMatrixPosition(rig.bones[n].matrixWorld);
      this.p[n] = p;
      const high = /Spine2|Neck|Head|Arm/.test(n) ? 1 : /Hips|UpLeg/.test(n) ? 0.5 : 0.08;
      const vx = vel.clone().addScaledVector(push, high);
      vx.x += (Math.random() - 0.5) * 0.7;
      vx.z += (Math.random() - 0.5) * 0.7;
      this.o[n] = p.clone().addScaledVector(vx, -H);
    }
    // one knee gives way first, so the fall never looks scripted
    const knee: Joint = Math.random() < 0.5 ? 'LeftLeg' : 'RightLeg',
      fwd = new THREE.Vector3(0, 0, -1).transformDirection(rig.bones.Hips.matrixWorld);
    this.o[knee].addScaledVector(fwd, 2.2 * H);
    for (const [a, b] of STICKS) this.len.push(this.p[a].distanceTo(this.p[b]));
    for (const n of [
      'Hips',
      'Spine',
      'Spine1',
      'Spine2',
      ...LIMBS.map(l => l[0]),
      'Head',
      'LeftFoot',
      'RightFoot',
      'LeftHand',
      'RightHand',
    ])
      this.q0[n] = rig.bones[n].getWorldQuaternion(new THREE.Quaternion());
    for (const [a, b] of LIMBS) this.dir0.set(a, this.p[b].clone().sub(this.p[a]).normalize());
    this.hips0 = this.frame('LeftUpLeg', 'RightUpLeg', 'Hips', 'Spine2').invert();
    this.chest0 = this.frame('LeftArm', 'RightArm', 'Spine2', 'Neck').invert();
  }
  private frame(l: Joint, r: Joint, lo: Joint, hi: Joint) {
    const x = this.p[r].clone().sub(this.p[l]).normalize(),
      y = this.p[hi].clone().sub(this.p[lo]);
    y.addScaledVector(x, -y.dot(x)).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)),
    );
  }
  update(dt: number) {
    this.age += dt;
    if (this.age > 7) return;
    this.acc = Math.min(this.acc + dt, 0.05);
    const floors = NAMES.map(n => this.floor(this.p[n])),
      calm = this.age > 3 ? 0.9 : 0.996;
    while (this.acc >= H) {
      this.acc -= H;
      NAMES.forEach((n, i) => {
        const p = this.p[n],
          o = this.o[n],
          vx = (p.x - o.x) * calm,
          vy = (p.y - o.y) * calm,
          vz = (p.z - o.z) * calm;
        o.copy(p);
        p.x += vx;
        p.y += vy - 9.8 * H * H;
        p.z += vz;
        const y = floors[i] + JOINTS[n];
        if (p.y < y) {
          p.y = y;
          o.x += (p.x - o.x) * 0.32; // friction
          o.z += (p.z - o.z) * 0.32;
          o.y = y + (o.y - y) * 0.1;
        }
      });
      for (let it = 0; it < 7; it++)
        STICKS.forEach(([a, b, slack], i) => {
          const A = this.p[a],
            B = this.p[b],
            dx = B.x - A.x,
            dy = B.y - A.y,
            dz = B.z - A.z,
            d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6,
            L = this.len[i];
          const want = slack === 1 ? L : d < L * slack ? L * slack : d > L * 1.12 ? L * 1.12 : d;
          if (want === d) return;
          const k = ((d - want) / d) * 0.5;
          A.x += dx * k;
          A.y += dy * k;
          A.z += dz * k;
          B.x -= dx * k;
          B.y -= dy * k;
          B.z -= dz * k;
        });
    }
    this.apply();
  }
  private apply() {
    const rig = this.rig,
      hips = this.frame('LeftUpLeg', 'RightUpLeg', 'Hips', 'Spine2').multiply(this.hips0),
      chest = this.frame('LeftArm', 'RightArm', 'Spine2', 'Neck').multiply(this.chest0),
      q = new THREE.Quaternion(),
      d = new THREE.Vector3();
    const H0 = rig.bones.Hips;
    H0.parent!.updateWorldMatrix(true, false);
    H0.position.copy(H0.parent!.worldToLocal(d.copy(this.p.Hips)));
    H0.updateWorldMatrix(false, false);
    const set = (n: string, by: THREE.Quaternion) => {
      rig.bones[n].updateWorldMatrix(false, false);
      rig.setWorldQ(rig.bones[n], q.copy(by).multiply(this.q0[n]));
    };
    set('Hips', hips);
    set('Spine', hips.clone().slerp(chest, 0.33));
    set('Spine1', hips.clone().slerp(chest, 0.66));
    set('Spine2', chest);
    for (const n of ['LeftShoulder', 'RightShoulder']) rig.bones[n].updateWorldMatrix(false, false);
    const turn = new THREE.Quaternion();
    for (const [a, b] of LIMBS) {
      const base = /Leg/.test(a) ? hips : chest,
        from = this.dir0.get(a)!.clone().applyQuaternion(base);
      turn.setFromUnitVectors(from, d.copy(this.p[b]).sub(this.p[a]).normalize()).multiply(base);
      set(a, turn);
      if (/Head|Hand|Foot/.test(b)) set(b, turn);
    }
  }
}
