import { beforeAll, describe, expect, it } from 'vitest';
import { initPhysics } from '../server/physics.ts';
import { type Player, Sim } from '../server/sim.ts';
import { MAP } from '../server/structure.ts';
import { cloneArms } from '../shared/combat.ts';
import { type Hole, HOLE_R, MAX_DEPTH, buried, floorAt, nextScoop } from '../shared/dig.ts';
import { type V3, dist, norm, rng } from '../shared/math.ts';
import { B, type Input, cloneMove } from '../shared/movement.ts';
import { stepPlayer } from '../shared/player.ts';
import type { ServerMsg } from '../shared/protocol.ts';
import { World } from '../shared/world.ts';
beforeAll(initPhysics);
const OPEN: V3 = [-31, 0.02, 8];
const setup = () => {
  const ev: ServerMsg[] = [],
    sim = new Sim(m => ev.push(m)),
    a = sim.addPlayer(0, 0),
    b = sim.addPlayer(1, 1);
  sim.live = true;
  sim.spawn(a, OPEN, 0);
  const go = (n: number, x: Partial<Input> = {}, p: Player = a) => {
    for (let i = 0; i < n; i++) {
      sim.pushInputs(p, sim.tick, [{ seq: p.lastSeq + 1, buttons: 0, yaw: 0, pitch: 0, slot: 0, ...x }]);
      sim.step();
    }
  };
  const shovel = () => {
    const s = sim.spawnProp('shovel', [a.move.p[0], 1.2, a.move.p[2] - 1.2], [0, 0, 0, 1]);
    go(1, { buttons: B.USE });
    expect(a.held).toBe(s);
    go(1);
    return s;
  };
  return { ev, sim, a, b, go, shovel };
};
const DEEP: Hole = { x: -31, z: 6, d: MAX_DEPTH };
describe('a hole', () => {
  it('has a level bottom, a raised rim, and changes nothing further out', () => {
    expect(floorAt([DEEP], DEEP.x, DEEP.z)).toBeCloseTo(-MAX_DEPTH);
    expect(floorAt([DEEP], DEEP.x + 1.55, DEEP.z)).toBeGreaterThan(0.25);
    expect(floorAt([DEEP], DEEP.x + HOLE_R + 0.001, DEEP.z)).toBe(0);
  });
  it('joins its neighbour into a trench without a wall between them', () => {
    const two = [DEEP, { ...DEEP, x: DEEP.x + 1.2 }];
    for (let x = 0; x <= 1.2; x += 0.1) expect(floorAt(two, DEEP.x + x, DEEP.z)).toBeLessThan(-0.4);
  });
  it('stops rays where its surface is', () => {
    const R = rng(3),
      w = new World(MAP);
    w.holes = [DEEP];
    let inside = 0;
    for (let i = 0; i < 500; i++) {
      const o: V3 = [DEEP.x + (R() - 0.5) * 8, 0.45 + R() * 3, DEEP.z + (R() - 0.5) * 8],
        to: V3 = [DEEP.x + (R() - 0.5) * 2, -0.5, DEEP.z + (R() - 0.5) * 2],
        d = norm([to[0] - o[0], to[1] - o[1], to[2] - o[2]]),
        h = w.raycast(o, d, 50, b => b.piece >= 0)!,
        y = o[1] + d[1] * h.t;
      expect(Math.abs(y - w.floor(o[0] + d[0] * h.t, o[2] + d[2] * h.t))).toBeLessThan(0.01);
      if (y < -0.1) inside++;
    }
    expect(inside).toBeGreaterThan(200);
  });
});
describe('digging', () => {
  it('takes four scoops to a full hole, keeps the shovel, and then stops', () => {
    const { ev, sim, a, go, shovel } = setup(),
      s = shovel();
    go(60 * 6, { buttons: B.RELOAD, pitch: -0.8 });
    const digs = ev.filter(e => e.t === 'dig');
    expect(digs.map(d => d.hole.d)).toEqual([0.25, 0.5, 0.75, 1]);
    expect(sim.world.holes).toHaveLength(1);
    expect(a.held).toBe(s);
    sim.reset();
    expect(sim.world.holes).toHaveLength(0);
  });
  it('is refused on a floor, against a wall and beyond the fence', () => {
    const w = new World(MAP),
      at = (x: number, z: number, y = 0, yaw = 0) => nextScoop(w, { p: [x, y, z], h: 1.8 }, yaw, 0);
    expect(at(OPEN[0], OPEN[2])).not.toBeNull();
    expect(at(OPEN[0], OPEN[2], 3)).toBeNull();
    expect(at(-37.5, 8, 0, Math.PI / 2)).toBeNull();
    const wall = MAP.pieces.find(p => p.mat === 'stone' && p.p[1] - p.h[1] < 0.1)!;
    expect(at(wall.p[0], wall.p[2] + 1.5)).toBeNull();
  });
  it('can open every stash, once, and gets everything out of it in reach', () => {
    for (const st of MAP.stashes) {
      const { sim, a, go, shovel } = setup();
      sim.reset();
      sim.spawn(a, [st.x, 0.02, st.z + 1.2], 0);
      shovel();
      const before = new Set(sim.props.keys());
      go(60 * 3, { buttons: B.RELOAD, pitch: -0.8 });
      expect(buried(sim.world.holes, st)).toBe(true);
      expect(sim.props.size).toBe(before.size);
      go(60 * 4, { buttons: B.RELOAD, pitch: -0.8 });
      const found = [...sim.props.values()].filter(p => !before.has(p.id));
      expect(found.map(p => p.kind)).toEqual(st.kinds);
      expect(buried(sim.world.holes, st)).toBe(false);
      for (const p of found) {
        expect(Math.hypot(p.p[0] - st.x, p.p[2] - st.z)).toBeLessThan(0.9);
        expect(p.p[1]).toBeGreaterThan(-MAX_DEPTH);
        expect(p.p[1]).toBeLessThan(-0.5);
      }
      expect(a.hp).toBe(100);
      // A second hole beside the first finds nothing more.
      const n = sim.props.size;
      sim.spawn(a, [st.x + 0.85, 0.3, st.z + 1.2], 0);
      go(60 * 5, { buttons: B.RELOAD, pitch: -0.8 });
      expect(sim.props.size).toBe(n);
      sim.reset();
      expect(buried(sim.world.holes, st)).toBe(true);
      sim.dispose();
    }
  });
  it('hides who crouches in it, and lets them shoot over the rim standing', () => {
    const { sim, a, b, go } = setup();
    sim.world.holes = [DEEP];
    sim.spawn(a, [DEEP.x, 0.02, DEEP.z], 0);
    sim.spawn(b, [DEEP.x, 0.02, DEEP.z - 15], Math.PI);
    go(60, { buttons: B.CROUCH });
    expect(a.move.p[1]).toBeCloseTo(-MAX_DEPTH, 1);
    const from: V3 = [DEEP.x, 1.66, DEEP.z - 15],
      sees = (y: number) => {
        const d: V3 = [0, y - from[1], 15],
          h = sim.world.raycast(from, norm(d), Math.hypot(...d) - 0.35, x => x.prop >= 0);
        return !h;
      };
    expect(sees(a.move.p[1] + a.move.h - 0.2)).toBe(false);
    go(60);
    expect(a.move.h).toBeCloseTo(1.8);
    expect(sees(a.move.p[1] + a.move.h - 0.14)).toBe(true);
  });
  it('can be walked out of in every direction', () => {
    for (let k = 0; k < 8; k++) {
      const { sim, a, go } = setup();
      sim.world.holes = [DEEP];
      sim.spawn(a, [DEEP.x, 0.02, DEEP.z], 0);
      go(30);
      go(70, { buttons: B.FWD, yaw: (k * Math.PI) / 4 });
      expect(Math.hypot(a.move.p[0] - DEEP.x, a.move.p[2] - DEEP.z), `${k}`).toBeGreaterThan(2.2);
      expect(a.move.p[1]).toBeCloseTo(0, 1);
      sim.dispose();
    }
  });
  it('lets loose things fall in, where they are drawn', () => {
    const { sim, go } = setup(),
      // Off the centre of its square, so that a swapped axis would show.
      hole = { x: -30.3, z: 5.1, d: MAX_DEPTH };
    sim.world.holes = [hole];
    sim.phys.dig(sim.world, hole);
    const inside = sim.spawnProp('bucket', [hole.x, 1, hole.z], [0, 0, 0, 1]),
      beside = sim.spawnProp('bucket', [hole.x - 3, 1, hole.z + 1], [0, 0, 0, 1]),
      far = sim.spawnProp('bucket', [20, 1, 10], [0, 0, 0, 1]);
    go(240);
    expect(inside.p[1]).toBeLessThan(-0.6);
    expect(beside.p[1]).toBeGreaterThan(0.12);
    expect(far.p[1]).toBeGreaterThan(0.12);
    const before = beside.p[1];
    sim.phys.levelGround();
    go(60);
    expect(beside.p[1]).toBeCloseTo(before, 1);
  });
  it('lets feet pass tools, food and tins on the ground, but not a plank', () => {
    for (const kind of ['shovel', 'potato', 'pie', 'milk', 'ammo', 'plank'] as const) {
      const { sim, a, go } = setup();
      sim.spawnProp(kind, [OPEN[0], 0.05, OPEN[2] - 1.5], kind === 'plank' ? [0.5, 0.5, 0.5, 0.5] : [0, 0, 0, 1]);
      let top = 0;
      for (let i = 0; i < 60; i++) {
        go(1, { buttons: B.FWD });
        top = Math.max(top, a.move.p[1]);
      }
      if (kind !== 'plank') expect(top).toBeLessThan(0.03);
      else expect(top).toBeGreaterThan(0.03);
      sim.dispose();
    }
  });
  it('legs do not fling a shovel about, which could hurt its owner in a narrow hole', () => {
    const { sim, a, go } = setup();
    sim.world.holes = [DEEP];
    sim.phys.dig(sim.world, DEEP);
    const s = sim.spawnProp('shovel', [DEEP.x, -0.5, DEEP.z], [0, 0.3, 0, 0.95]);
    go(120);
    const before = [...s.p] as V3;
    let low = 0;
    for (let i = 0; i < 240; i++) {
      go(1, { buttons: B.FWD, yaw: Math.atan2(a.move.p[0] - DEEP.x, a.move.p[2] - DEEP.z) });
      low = Math.min(low, a.move.p[1]);
    }
    expect(low).toBeLessThan(-0.8); // right over it
    expect(dist(s.p, before)).toBeLessThan(0.02);
    expect(a.hp).toBe(100);
  });
  it('keeps the client and the server together on uneven ground', () => {
    const { sim, a } = setup(),
      R = rng(8),
      w = new World(MAP);
    sim.world.holes = w.holes = [DEEP, { x: -29.6, z: 7, d: 0.5 }];
    for (const p of [...sim.props.values()]) sim.removeProp(p, false);
    const me = { move: cloneMove(a.move), arms: cloneArms(a.arms) };
    let yaw = 0;
    for (let i = 1; i < 1500; i++) {
      if (i % 25 === 0) yaw = Math.atan2(me.move.p[0] - DEEP.x, me.move.p[2] - DEEP.z) + (R() - 0.5) * 2;
      const inp: Input = { seq: i, buttons: B.FWD | (R() < 0.05 ? B.JUMP : 0) | (i % 200 < 60 ? B.CROUCH : 0), yaw, pitch: 0, slot: 0 }; // prettier-ignore
      sim.pushInputs(a, sim.tick, [inp]);
      sim.step();
      stepPlayer(me, inp, w, { frozen: false, held: null });
      expect(a.move.p).toEqual(me.move.p);
    }
  });
});
