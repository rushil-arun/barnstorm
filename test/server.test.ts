import { beforeAll, describe, expect, it } from 'vitest';
import { initPhysics } from '../server/physics.ts';
import { type Player, Sim } from '../server/sim.ts';
import { type Conn, Room } from '../server/room.ts';
import { MAP } from '../server/structure.ts';
import { World, makeBox } from '../shared/world.ts';
import { B, cloneMove, type Input } from '../shared/movement.ts';
import { newArms } from '../shared/combat.ts';
import { BARN, HOUSE } from '../shared/map.ts';
import { type ServerMsg, type Snapshot, decodeSnapshot, quantInput } from '../shared/protocol.ts';
import { type PropKind } from '../shared/props.ts';
import { rng, type V3 } from '../shared/math.ts';
import { stepPlayer } from '../shared/player.ts';
const R = rng(42);
beforeAll(initPhysics);
const setup = () => {
  const ev: ServerMsg[] = [],
    sim = new Sim(m => ev.push(m)),
    a = sim.addPlayer(0, 0),
    b = sim.addPlayer(1, 1);
  sim.live = true;
  const seq = [0, 0];
  const go = (n: number, x: Partial<Input> = {}, y: Partial<Input> = {}) => {
    for (let i = 0; i < n; i++) {
      for (const [p, o, k] of [
        [a, x, 0],
        [b, y, 1],
      ] as const)
        sim.pushInputs(p, sim.tick, [{ seq: ++seq[k], buttons: 0, yaw: p.yaw, pitch: p.pitch, slot: 0, ...o }]);
      sim.step();
    }
  };
  return {
    ev,
    sim,
    a,
    b,
    go,
    of: <T extends ServerMsg['t']>(t: T) => ev.filter(e => e.t === t) as Extract<ServerMsg, { t: T }>[],
  };
};
const OPEN: V3 = [-31, 0.02, 8]; // empty strip on the west side, looking north (-z)
const hold = (s: Sim, p: Player, kind: PropKind) => {
  const f = s.spawnProp(kind, [p.move.p[0], 1.2, p.move.p[2] - 1.2], [0, 0, 0, 1]);
  s.pushInputs(p, s.tick, [{ seq: p.lastSeq + 1, buttons: B.USE, yaw: 0, pitch: -0.15, slot: 0 }]);
  s.step();
  expect(p.held).toBe(f);
  return f;
};
describe('combat', () => {
  it('rewinds targets to what the shooter saw', () => {
    const hitAt = (lag: number) => {
      const { sim, a, b, go, of } = setup();
      sim.spawn(a, OPEN, 0);
      sim.spawn(b, [OPEN[0] - 2, 0.02, -12], 0);
      go(40, {}, { buttons: B.RIGHT, yaw: 0 });
      const past = sim.poseAt(b, sim.tick - 9)!,
        dx = past.p[0] - a.move.p[0],
        dz = past.p[2] - a.move.p[2];
      a.arms.ads = 1;
      sim.pushInputs(a, sim.tick - lag, [
        { seq: a.lastSeq + 1, buttons: B.FIRE | B.ADS, yaw: Math.atan2(-dx, -dz), pitch: -0.03, slot: 0 },
      ]);
      sim.step();
      return of('hurt').some(h => h.id === 1);
    };
    expect(hitAt(9)).toBe(true);
    expect(hitAt(0)).toBe(false);
  });
  it('a carried crate stops bullets and wears out', () => {
    const { sim, a, b, go, of } = setup();
    sim.spawn(a, [OPEN[0], 0.02, 0], Math.PI);
    sim.spawn(b, OPEN, 0);
    const crate = hold(sim, b, 'crate');
    const hp = crate.hp;
    const pitch = Math.atan2(1.05 - 1.66, 8);
    go(1, { yaw: Math.PI, pitch, buttons: B.ADS }, { yaw: 0 });
    go(12, { yaw: Math.PI, pitch, buttons: B.ADS }, { yaw: 0 });
    go(1, { yaw: Math.PI, pitch, buttons: B.FIRE | B.ADS }, { yaw: 0 });
    expect(of('shot').length).toBe(1);
    expect(b.hp).toBe(100);
    expect(crate.hp).toBeLessThan(hp);
    go(200, { yaw: Math.PI, pitch, buttons: B.FIRE | B.ADS }, { yaw: 0 });
    expect(sim.props.has(crate.id)).toBe(false);
    expect(b.hp).toBeLessThan(100);
  });
  it('thrown crates hurt', () => {
    const { sim, a, b, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    sim.spawn(b, [OPEN[0], 0.02, OPEN[2] - 5], 0);
    hold(sim, a, 'crate');
    go(3, { yaw: 0, pitch: 0 });
    go(1, { buttons: B.FIRE, yaw: 0, pitch: 0.02 });
    go(60);
    const h = of('hurt').filter(x => x.cause === 'prop');
    expect(h.length).toBe(1);
    expect(h[0].by).toBe(0);
    expect(h[0].dmg).toBeGreaterThan(20);
    expect(h[0].dmg).toBeLessThan(55);
    expect(of('shot').length).toBe(0);
  });
  it('red barrels explode in a chain', () => {
    const { sim, a, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    const p = sim.spawnProp('barrel_red', [-31, 0.5, -10], [0, 0, 0, 1]);
    sim.spawnProp('barrel_red', [-31, 0.5, -12.5], [0, 0, 0, 1]);
    go(5);
    sim.hurtProp(p, 100, 0);
    go(40);
    expect(of('boom').length).toBe(2);
  });
  it('grenades fly and go off', () => {
    const { sim, a, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    go(30, { slot: 4 });
    go(1, { slot: 4, buttons: B.FIRE });
    go(170, { slot: 4 });
    expect(of('boom').length).toBe(1);
    expect(of('boom')[0].at[2]).toBeLessThan(OPEN[2] - 6);
  });
});
describe('destruction', () => {
  it('a bomb opens up the barn, frame and all, without levelling it', () => {
    const { sim, a, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    const w = BARN.x + BARN.w / 2;
    sim.explode([w + 0.6, 0.3, BARN.z + 5], 9, 170, 0, 'bomb');
    const t = performance.now();
    go(1);
    const ms = performance.now() - t;
    const barn = MAP.pieces.filter(p => p.group === 'barn'),
      dead = barn.filter(p => !sim.world.alive[p.id]);
    console.log(
      `bomb: ${dead.length}/${barn.length} barn pieces, ${of('fall').flatMap(f => f.ids).length} collapsed, ${ms.toFixed(1)} ms`,
    );
    expect(dead.length).toBeGreaterThan(40);
    expect(dead.length).toBeLessThan(barn.length * 0.75);
    expect(dead.some(p => p.mat === 'beam')).toBe(true);
    expect(sim.world.raycast([w + 3, 1, BARN.z + 5], [-1, 0, 0], 5)?.piece ?? -1).toBe(-1);
  });
  it('unsupported pieces collapse and gunfire leaves the frame', () => {
    const { sim, a, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    const posts = MAP.pieces.filter(p => p.group.startsWith('fencex24') && p.h[1] > 0.5);
    for (const p of posts) sim.hurtPiece(p.id, 1e4, p.p, 0.5);
    go(1);
    expect(of('fall').flatMap(f => f.ids).length).toBeGreaterThan(5);
    const beam = MAP.pieces.find(p => p.mat === 'beam')!;
    for (let i = 0; i < 12; i++) sim.hurtPiece(beam.id, 34, beam.p, 0.2);
    expect(sim.world.alive[beam.id]).toBe(1);
  });
});
describe('props', () => {
  it('a placed ladder stands against a wall and can be climbed', () => {
    const { sim, a, go } = setup();
    const wall = HOUSE.z + HOUSE.l / 2;
    sim.spawn(a, [HOUSE.x, 0.02, wall + 2.0], 0);
    go(5, { yaw: 0 });
    const l = sim.spawnProp('ladder', [HOUSE.x, 1.75, wall + 1.0], [0, 0, 0, 1]);
    go(1, { buttons: B.USE, yaw: 0 });
    expect(a.held).toBe(l);
    go(3, { yaw: 0 });
    go(1, { buttons: B.PLACE, yaw: 0 });
    go(60, { yaw: 0 });
    expect(l.q[3] ** 2 + l.q[1] ** 2).toBeGreaterThan(0.98);
    expect(l.p[2] - wall).toBeLessThan(0.4);
    go(50, { buttons: B.FWD, yaw: 0, pitch: 0.2 });
    expect(a.move.p[1]).toBeGreaterThan(1.5);
  });
  it('never releases inside a wall', () => {
    const { sim, a, go } = setup();
    const z = HOUSE.z + HOUSE.l / 2;
    sim.spawn(a, [HOUSE.x, 0.02, z + 0.6], 0);
    const c = sim.spawnProp('crate', [HOUSE.x + 1.6, 0.42, z + 1.2], [0, 0, 0, 1]);
    a.held = c;
    c.holder = a;
    sim.phys.remove(c.body!);
    c.body = null;
    sim.world.props.delete(c.id);
    go(1, { yaw: 0 });
    go(1, { yaw: 0, buttons: B.FIRE });
    go(80, { yaw: 0 });
    expect(c.p[2]).toBeGreaterThan(z);
  });
  it('everything is at rest when a round starts', () => {
    const s1 = new Sim(() => {}),
      s = new Sim(() => {});
    const at = [...s.props.values()].map(p => [...p.p]);
    s.live = true;
    for (let i = 0; i < 120; i++) s.step();
    const moved = [...s.props.values()]
      .filter((p, i) => Math.hypot(p.p[0] - at[i][0], p.p[1] - at[i][1], p.p[2] - at[i][2]) > 0.1)
      .map(p => p.kind);
    console.log('moved after start', moved, 'awake', s.netProps().length);
    expect(moved.length).toBeLessThan(4);
    s1.dispose();
  });
});
describe('netcode', () => {
  it('flooding inputs is no faster than real time', () => {
    const { sim, a } = setup();
    sim.spawn(a, OPEN, 0);
    let seq = 0;
    for (let t = 0; t < 120; t++) {
      sim.pushInputs(
        a,
        sim.tick,
        Array.from({ length: 6 }, () => ({ seq: ++seq, buttons: B.FWD | B.SPRINT, yaw: 0, pitch: 0, slot: 0 })),
      );
      sim.step();
    }
    expect(OPEN[2] - a.move.p[2]).toBeLessThan(7.4 * 2.35);
  });
  it('client prediction matches the server exactly', () => {
    const { sim, a, go } = setup();
    sim.spawn(a, [-6, 0.02, 0], 0);
    go(1);
    const w = new World(MAP),
      mine = cloneMove(a.move),
      arms = newArms();
    let seq = a.lastSeq,
      y = 0,
      worst = 0;
    for (let i = 0; i < 1500; i++) {
      if (i % 30 === 0) y = R() * 6.28;
      const inp = quantInput({
        seq: ++seq,
        buttons: (R() * 128) | (i % 200 > 180 ? B.FIRE : 0),
        yaw: y,
        pitch: 0.1,
        slot: (i / 300) | (0 % 3),
      });
      w.alive.set(sim.world.alive);
      w.props = new Map([...sim.world.props].map(([id, b]) => [id, makeBox(b.p, b.h, sim.props.get(id)!.q, -1, id)]));
      stepPlayer({ move: mine, arms }, inp, w, { frozen: false, held: null });
      sim.pushInputs(a, sim.tick, [inp]);
      sim.step();
      if (a.held) break;
      worst = Math.max(worst, Math.hypot(mine.p[0] - a.move.p[0], mine.p[1] - a.move.p[1], mine.p[2] - a.move.p[2]));
    }
    expect(worst).toBeLessThan(1e-9);
    expect(arms.ammo).toEqual(a.arms.ammo);
  });
});
describe('match', () => {
  it('3v3 bots play a full match in real rooms', () => {
    let bytes = 0,
      snaps = 0,
      last: Snapshot | null = null;
    const msgs: ServerMsg[] = [];
    let json = 0;
    const conn: Conn = {
      send: m => {
        msgs.push(m);
        json += JSON.stringify(m).length;
      },
      sendFast: b => {
        bytes += b.length;
        snaps++;
        last = decodeSnapshot(b);
      },
    };
    const r = new Room('TEST', 3, false, true);
    r.join('me', conn);
    const times: number[] = [];
    let n = 0;
    const causes: Record<string, number> = {};
    while (r.phase !== 'matchEnd' && n < 60 * 60 * 25) {
      const t = performance.now();
      r.tick();
      times.push(performance.now() - t);
      n++;
    }
    times.sort((a, b) => a - b);
    for (const m of msgs) if (m.t === 'die') causes[m.cause] = (causes[m.cause] ?? 0) + 1;
    const sum = times.reduce((a, b) => a + b, 0),
      sec = n / 60;
    console.log({
      rounds: r.round,
      score: r.score,
      sec: Math.round(sec),
      causes,
      meanMs: +(sum / n).toFixed(3),
      p99: +times[(n * 0.99) | 0].toFixed(2),
      max: +times[n - 1].toFixed(1),
      cpuPct: +((sum / 1000 / sec) * 100).toFixed(1),
      snapKBs: +(bytes / 1024 / sec).toFixed(1),
      jsonKBs: +(json / 1024 / sec).toFixed(2),
      avgSnap: Math.round(bytes / snaps),
    });
    expect(r.phase).toBe('matchEnd');
    expect(Math.max(...r.score)).toBe(5);
    expect(last).not.toBeNull();
    expect(msgs.filter(m => m.t === 'die').length).toBeGreaterThan(10);
  }, 300000);
});
