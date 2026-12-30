/** Rapier wrapper. Loose props are dynamic bodies, pieces are fixed colliders, players are kinematic capsules that shove props. */
import RAPIER from '@dimforge/rapier3d-compat';
import type { Quat, V3 } from '../shared/math.ts';
import { DT, PLAYER_R, STAND_H } from '../shared/constants.ts';
import { type PropKind, propDef, underfoot } from '../shared/props.ts';
import { HOLE_R, type Hole } from '../shared/dig.ts';
import type { World } from '../shared/world.ts';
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
interface Slab {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  c: RAPIER.Collider;
}
const TILE = 4,
  STEPS = 20;
export class Physics {
  private slabs: Slab[] = [];
  private tiles = new Map<string, RAPIER.Collider>();
  w: RAPIER.World;
  pieces: RAPIER.Collider[];
  constructor() {
    this.w = new RAPIER.World({ x: 0, y: -14, z: 0 });
    this.w.timestep = DT;
    this.levelGround();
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
  /** One slab, until someone digs. */
  levelGround() {
    if (this.slabs.length === 1 && !this.tiles.size) return;
    for (const c of [...this.slabs.map(s => s.c), ...this.tiles.values()]) this.w.removeCollider(c, false);
    this.tiles.clear();
    this.slabs = [this.slab(-80, 80, -80, 80)];
  }
  private slab(x0: number, x1: number, z0: number, z1: number): Slab {
    const at = RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, 1, (z1 - z0) / 2).setFriction(0.8);
    return { x0, x1, z0, z1, c: this.w.createCollider(at.setTranslation((x0 + x1) / 2, -1, (z0 + z1) / 2)) };
  }
  /** Replaces the squares of level ground that this hole reaches by their real shape. */
  dig(world: World, hole: Hole) {
    const cell = (v: number) => Math.floor(v / TILE);
    for (let i = cell(hole.x - HOLE_R); i <= cell(hole.x + HOLE_R); i++)
      for (let k = cell(hole.z - HOLE_R); k <= cell(hole.z + HOLE_R); k++) {
        const key = `${i},${k}`,
          x = i * TILE,
          z = k * TILE,
          old = this.tiles.get(key);
        if (old) this.w.removeCollider(old, true);
        else {
          const at = this.slabs.findIndex(s => x >= s.x0 && x < s.x1 && z >= s.z0 && z < s.z1);
          if (at < 0) continue;
          const [s] = this.slabs.splice(at, 1);
          this.w.removeCollider(s.c, true);
          for (const r of [
            [s.x0, s.x1, s.z0, z],
            [s.x0, s.x1, z + TILE, s.z1],
            [s.x0, x, z, z + TILE],
            [x + TILE, s.x1, z, z + TILE],
          ] as const)
            if (r[1] > r[0] && r[3] > r[2]) this.slabs.push(this.slab(...r));
        }
        const h = new Float32Array((STEPS + 1) ** 2);
        for (let a = 0; a <= STEPS; a++)
          for (let b = 0; b <= STEPS; b++)
            h[a * (STEPS + 1) + b] = world.floor(x + (a / STEPS) * TILE, z + (b / STEPS) * TILE);
        this.tiles.set(
          key,
          this.w.createCollider(
            RAPIER.ColliderDesc.heightfield(STEPS, STEPS, h, { x: TILE, y: 1, z: TILE })
              .setTranslation(x + TILE / 2, 0, z + TILE / 2)
              .setFriction(0.9),
          ),
        );
      }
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
    if (underfoot(d.h)) c.setCollisionGroups(0xffff_fffd); // everything but players
    this.w.createCollider(c.setMass(d.mass).setFriction(fr).setRestitution(re), b);
    if (v) {
      b.setLinvel(vec(v), true);
      b.enableCcd(true);
    }
    return b;
  }
  player(): Body {
    const b = this.w.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -50, 0));
    this.w.createCollider(
      RAPIER.ColliderDesc.capsule(STAND_H / 2 - PLAYER_R, PLAYER_R * 0.9)
        .setFriction(0.2)
        .setCollisionGroups(0x0002_ffff),
      b,
    );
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
