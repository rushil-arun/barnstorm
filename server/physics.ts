/** Rapier wrapper. Loose props are dynamic bodies, pieces are fixed colliders, players are kinematic capsules that shove props. */
import RAPIER from '@dimforge/rapier3d-compat';
import type { Quat, V3 } from '../shared/math.ts';
import { DT, PLAYER_R, STAND_H } from '../shared/constants.ts';
import { type PropKind, propDef } from '../shared/props.ts';
import { MAP } from './structure.ts';
let ready: Promise<void> | null = null;
export const initPhysics = () => (ready ??= RAPIER.init());
export type Body = RAPIER.RigidBody;
export const vec = (v: V3) => ({ x: v[0], y: v[1], z: v[2] });
export const arr = (v: { x: number; y: number; z: number }): V3 => [v.x, v.y, v.z];
export const qarr = (q: { x: number; y: number; z: number; w: number }): Quat => [q.x, q.y, q.z, q.w];
const SURF: Record<string, [friction: number, restitution: number]> = {
  wood: [0.6, 0.15],
  metal: [0.45, 0.2],
  hay: [0.9, 0.02],
  plastic: [0.4, 0.3],
  rubber: [0.9, 0.5],
  paper: [0.6, 0.05],
};
export class Physics {
  w: RAPIER.World;
  pieces: RAPIER.Collider[];
  constructor() {
    this.w = new RAPIER.World({ x: 0, y: -14, z: 0 });
    this.w.timestep = DT;
    this.w.createCollider(RAPIER.ColliderDesc.cuboid(80, 1, 80).setTranslation(0, -1, 0).setFriction(0.8));
    this.pieces = MAP.pieces.map(p =>
      this.w.createCollider(
        RAPIER.ColliderDesc.cuboid(...p.h)
          .setTranslation(...p.p)
          .setRotation({ x: p.q[0], y: p.q[1], z: p.q[2], w: p.q[3] })
          .setFriction(0.7)
          .setRestitution(0.05),
      ),
    );
  }
  prop(kind: PropKind, p: V3, q: Quat, v?: V3): Body {
    const d = propDef(kind),
      [fr, re] = SURF[d.mat],
      b = this.w.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(...p)
          .setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] })
          .setLinearDamping(0.08)
          .setAngularDamping(d.shape === 'cyl' ? 0.9 : 0.5),
      );
    const c =
      d.shape === 'cyl' && d.h[1] > 0.12
        ? RAPIER.ColliderDesc.cylinder(d.h[1], d.h[0])
        : RAPIER.ColliderDesc.cuboid(...d.h);
    this.w.createCollider(c.setMass(d.mass).setFriction(fr).setRestitution(re), b);
    if (v) {
      b.setLinvel(vec(v), true);
      b.enableCcd(true);
    }
    return b;
  }
  player(): Body {
    const b = this.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50, 0));
    this.w.createCollider(RAPIER.ColliderDesc.capsule(STAND_H / 2 - PLAYER_R, PLAYER_R * 0.9).setFriction(0.2), b);
    return b;
  }
  setFixed(b: Body, fixed: boolean) {
    b.setBodyType(fixed ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic, true);
  }
  remove(b: Body) {
    this.w.removeRigidBody(b);
  }
  /** World.step() minus its bookkeeping for torn soft bodies, which re-walks all ~2000 colliders in JS every tick. */
  step() {
    const w = this.w;
    w.physicsPipeline.step(
      w.gravity,
      w.integrationParameters,
      w.islands,
      w.broadPhase,
      w.narrowPhase,
      w.bodies,
      w.colliders,
      w.softBodies,
      w.impulseJoints,
      w.multibodyJoints,
      w.ccdSolver,
    );
  }
  free() {
    this.w.free();
  }
}
