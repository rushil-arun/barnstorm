import { beforeAll, describe, expect, it } from 'vitest';
import { initPhysics } from '../server/physics.ts';
import { type Player, Sim } from '../server/sim.ts';
import { type Conn, Room } from '../server/room.ts';
import { MAP } from '../server/structure.ts';
import { World, makeBox } from '../shared/world.ts';
import { B, cloneMove, type Input } from '../shared/movement.ts';
import { cloneArms } from '../shared/combat.ts';
import { BARN, HOUSE } from '../shared/map.ts';
import { type ServerMsg, type Snapshot, decodeSnapshot, quantInput } from '../shared/protocol.ts';
import { type PropKind } from '../shared/props.ts';
import { dist, rng, type V3 } from '../shared/math.ts';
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
  it('two aimed shotgun blasts kill at 12 m, and four pistol shots do', () => {
    const { sim, a, b, go, of } = setup();
    const damage = (slot: number, d: number, n: number) => {
      const least: number[] = [];
      for (let run = 0; run < 12; run++) {
        sim.spawn(a, OPEN, 0);
        sim.spawn(b, [OPEN[0], 0.02, OPEN[2] - d], 0);
        const aim = { slot, yaw: 0, pitch: -Math.atan2(0.45, d) },
          hurt = of('hurt').length;
        go(40, { ...aim, buttons: B.ADS });
        for (let i = 0; i < n; i++) {
          b.hp = 100;
          go(1, { ...aim, buttons: B.ADS | B.FIRE });
          go(24, { ...aim, buttons: B.ADS });
        }
        least.push(
          of('hurt')
            .slice(hurt)
            .reduce((sum, h) => sum + h.dmg, 0),
        );
      }
      return Math.min(...least);
    };
    expect(damage(1, 12, 2)).toBeGreaterThanOrEqual(100);
    expect(damage(2, 12, 4)).toBeGreaterThanOrEqual(100);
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
  it('placing stands a thing in front, and dropping lets it fall from the hands', () => {
    for (const kind of ['hay', 'barrel', 'crate', 'tyre', 'bucket', 'ladder'] as const)
      for (const buttons of [B.PLACE, B.USE]) {
        const { sim, a, go } = setup();
        for (const p of [...sim.props.values()]) sim.removeProp(p, false);
        sim.spawn(a, OPEN, 0);
        go(30);
        const f = hold(sim, a, kind);
        a.lastSeq = 0;
        go(1);
        sim.pushInputs(a, sim.tick, [{ seq: 1e6, buttons, yaw: 0, pitch: -0.15, slot: 0 }]);
        sim.step();
        expect(a.held).toBeNull();
        const at = [...f.p] as V3;
        for (let i = 0; i < 120; i++) sim.step();
        if (buttons === B.PLACE) expect(dist(f.p, at), kind).toBeLessThan(0.1);
        else expect(f.p[1], kind).toBeLessThan(at[1] - 0.1);
        expect(dist(f.p, a.move.p), kind).toBeLessThan(2.5);
        sim.dispose();
      }
  });
  it('food heals the hurt after a moment, and is wasted on nobody', () => {
    const { sim, a, go, of } = setup();
    sim.spawn(a, OPEN, 0);
    const pie = hold(sim, a, 'pie');
    a.lastSeq = 0;
    go(1);
    const press = () => (sim.pushInputs(a, sim.tick, [{ seq: a.lastSeq + 1, buttons: B.RELOAD, yaw: 0, pitch: 0, slot: 0 }]), sim.step()); // prettier-ignore
    const wait = (n: number) => {
      for (let i = 0; i < n; i++) {
        sim.pushInputs(a, sim.tick, [{ seq: a.lastSeq + 1, buttons: 0, yaw: 0, pitch: 0, slot: 0 }]);
        sim.step();
      }
    };
    press();
    wait(200);
    expect(a.held).toBe(pie); // unhurt: nothing to eat for
    a.hp = 30;
    press();
    wait(170);
    expect(a.hp).toBe(30); // still chewing
    wait(15);
    expect(a.hp).toBe(90);
    expect(a.held).toBeNull();
    expect(sim.props.has(pie.id)).toBe(false);
    expect(of('prop-').some(e => e.id === pie.id && !e.broken)).toBe(true);
  });
  it('grabs the apple on a crate when aiming just beside it, and the crate when aiming at the crate', () => {
    const { sim, a, go } = setup();
    sim.spawn(a, OPEN, 0);
    const crate = sim.spawnProp('crate', [OPEN[0], 0.41, OPEN[2] - 1.6], [0, 0, 0, 1]),
      apple = sim.spawnProp('apple', [OPEN[0], 0.87, OPEN[2] - 1.6], [0, 0, 0, 1]);
    go(20);
    const at = (y: number) => {
      a.yaw = 0.07;
      a.pitch = Math.atan2(y - (a.move.p[1] + 1.66), 1.6);
      return sim.aimedProp(a);
    };
    expect(at(0.83)).toBe(apple);
    expect(at(0.3)).toBe(crate);
  });
  it('letting go of food stops the meal', () => {
    const { sim, a } = setup();
    sim.spawn(a, OPEN, 0);
    hold(sim, a, 'milk');
    a.hp = 30;
    for (const [buttons, n] of [
      [0, 1],
      [B.RELOAD, 1],
      [0, 30],
      [B.USE, 1],
      [0, 200],
    ])
      for (let i = 0; i < n; i++) {
        sim.pushInputs(a, sim.tick, [{ seq: a.lastSeq + 1, buttons, yaw: 0, pitch: 0, slot: 0 }]);
        sim.step();
      }
    expect(a.hp).toBe(30);
  });
  it('an ammo tin fills the spare rounds and adds one grenade', () => {
    const { sim, a } = setup();
    sim.spawn(a, OPEN, 0);
    a.arms.reserve = a.arms.reserve.map(() => 0);
    a.arms.ammo[4] = 0;
    hold(sim, a, 'ammo');
    for (let i = 0; i < 120; i++) {
      sim.pushInputs(a, sim.tick, [{ seq: a.lastSeq + 1, buttons: i === 1 ? B.RELOAD : 0, yaw: 0, pitch: 0, slot: 0 }]);
      sim.step();
    }
    expect(a.held).toBeNull();
    expect(a.arms.reserve).toEqual([60, 24, 54, 0, 0, 90]);
    expect(a.arms.ammo[4]).toBe(1);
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
  it('client prediction matches the server exactly, also while carrying, throwing and frozen', () => {
    const { sim, a, go, ev } = setup();
    sim.spawn(a, [-6, 0.02, 0], 0);
    go(1);
    const w = new World(MAP),
      mine = { move: cloneMove(a.move), arms: cloneArms(a.arms) },
      actions: Record<string, number> = {};
    let seq = a.lastSeq,
      yaw = 0,
      worst = 0,
      carried = 0,
      frozen = 0,
      knocks = 0;
    for (let i = 0; i < 4000; i++) {
      if (i % 30 === 0) yaw = R() * 6.28;
      if (i % 400 === 0 && !a.held) {
        // put something within reach, look at it and grab it
        const at: V3 = [a.move.p[0] - Math.sin(yaw) * 1.3, a.move.p[1] + 1.2, a.move.p[2] - Math.cos(yaw) * 1.3];
        sim.spawnProp(R() < 0.5 ? 'crate' : 'bucket', at, [0, 0, 0, 1]);
      }
      sim.frozen = i % 1000 > 900;
      const use = i % 400 === 1 ? B.USE : 0,
        act = i % 400 === 200 ? [B.FIRE, B.PLACE, B.DROP][((i / 400) % 3) | 0] : 0,
        shoot = i % 200 > 170 ? B.FIRE : 0;
      const inp = quantInput({
        seq: ++seq,
        buttons: ((R() * 128) & (use ? 0 : 127)) | use | act | shoot,
        yaw,
        pitch: use ? -0.2 : 0.1,
        slot: ((i / 300) | 0) % 3,
      });
      w.alive.set(sim.world.alive);
      w.props = new Map([...sim.world.props].map(([id, x]) => [id, makeBox(x.p, x.h, sim.props.get(id)!.q, -1, id)]));
      const held = a.held?.kind ?? null;
      if (held) carried++;
      if (sim.frozen) frozen++;
      const { action } = stepPlayer(mine, inp, w, { frozen: sim.frozen, held });
      if (action) actions[action] = (actions[action] ?? 0) + 1;
      sim.pushInputs(a, sim.tick, [inp]);
      const seen = ev.length;
      sim.step();
      // A thrown prop that bounces back knocks the player. Only the server knows that push; clients take it from the snapshot.
      if (ev.slice(seen).some(e => e.t === 'hurt' && e.id === a.id && e.cause === 'prop')) {
        mine.move.v = [...a.move.v];
        knocks++;
      }
      worst = Math.max(worst, dist(mine.move.p, a.move.p), dist(mine.move.v, a.move.v));
    }
    expect(worst).toBe(0);
    expect(knocks).toBeLessThan(5);
    expect(mine.arms).toEqual(a.arms);
    expect(carried).toBeGreaterThan(200);
    expect(frozen).toBeGreaterThan(200);
    expect(actions.throw).toBeGreaterThan(0);
    expect(actions.place).toBeGreaterThan(0);
  });
  it('sheds queued latency once a connection settles', () => {
    const { sim, a } = setup();
    sim.spawn(a, OPEN, 0);
    let seq = 0;
    const push = (n: number) => {
      for (let i = 0; i < n; i++) sim.pushInputs(a, sim.tick, [{ seq: ++seq, buttons: 0, yaw: 0, pitch: 0, slot: 0 }]);
    };
    push(3); // a burst arrives, then one input per tick
    for (let t = 0; t < 300; t++) {
      push(1);
      sim.step();
    }
    expect(seq - a.ack).toBe(0);
  });
});
describe('lobby', () => {
  const join = (r: Room, name: string) => {
    const got: ServerMsg[] = [];
    const m = r.join(name, { send: x => got.push(x), sendFast: () => {} });
    return {
      m,
      got,
      last: <T extends ServerMsg['t']>(t: T) => got.findLast(x => x.t === t) as Extract<ServerMsg, { t: T }>,
    };
  };
  it('balances teams, starts quick matches when full and refuses extras', () => {
    const r = new Room('QUIK', 1, true);
    const a = join(r, 'A');
    expect(r.phase).toBe('lobby');
    const b = join(r, 'B');
    expect([a.m!.team, b.m!.team]).toEqual([0, 1]);
    expect(r.phase).toBe('countdown');
    expect(join(r, 'C').m).toBeNull();
    r.leave(b.m!.id);
    r.tick();
    expect(r.phase).toBe('lobby');
  });
  it('practice starts for the first player, but a friend joining between matches waits for the host', () => {
    const r = new Room('PRAC', 2, false, true);
    join(r, 'A');
    expect(r.phase).toBe('countdown');
    for (let i = 0; i < 60 * 60 * 20 && (r.phase as string) !== 'lobby'; i++) r.tick();
    expect(r.phase).toBe('lobby');
    const friend = join(r, 'B');
    expect(friend.m).not.toBeNull();
    expect(r.phase).toBe('lobby');
  }, 30_000);
  it('only the host controls bots and start, and the host role moves on', () => {
    const r = new Room('HOST', 2, false),
      a = join(r, 'A').m!,
      b = join(r, 'B').m!;
    r.handle(b.id, { t: 'bots', on: true, level: 'medium' });
    expect(r.members.size).toBe(2);
    r.leave(a.id);
    r.handle(b.id, { t: 'start' });
    expect(r.phase).toBe('lobby'); // nobody to play against
    r.handle(b.id, { t: 'bots', on: true, level: 'medium' });
    expect(r.members.size).toBe(4);
    r.handle(b.id, { t: 'start' });
    expect(r.phase).toBe('countdown');
  });
  it('the host sets how good the bots are, and it carries over to bots already seated', () => {
    const r = new Room('SKIL', 2, false),
      a = join(r, 'A').m!,
      b = join(r, 'B').m!;
    r.handle(a.id, { t: 'bots', on: true, level: 'easy' });
    r.handle(b.id, { t: 'bots', on: true, level: 'hard' });
    expect(r.level).toBe('easy');
    const seated = [...r.members.values()].filter(m => m.bot);
    r.handle(a.id, { t: 'bots', on: true, level: 'hard' });
    expect(r.level).toBe('hard');
    expect([...r.members.values()].filter(m => m.bot)).toEqual(seated);
  });
  it('freezes players during the countdown and swaps sides each round', () => {
    const r = new Room('SIDE', 1, true),
      a = join(r, 'A').m!,
      b = join(r, 'B').m!;
    const start: V3 = [...a.player.move.p];
    let seq = 0;
    while (r.phase === 'countdown') {
      r.input(a.id, r.sim.tick, [{ seq: ++seq, buttons: B.FWD | B.FIRE, yaw: a.player.yaw, pitch: 0, slot: 0 }]);
      r.tick();
    }
    expect(dist(a.player.move.p, start)).toBeLessThan(0.05);
    expect(a.player.arms.ammo[0]).toBe(12);
    r.sim.hurt(b.player, 200, a.id, 'rifle', false, start);
    while (r.round === 1) r.tick();
    expect(r.score).toEqual([1, 0]);
    expect(dist(a.player.move.p, start)).toBeGreaterThan(30);
    expect(b.player.alive).toBe(true);
  });
  it('replays identically from the same room code', () => {
    const play = () => {
      const r = new Room('SEED', 2, false, true),
        { got } = join(r, 'A');
      for (let i = 0; i < 1800; i++) r.tick();
      return JSON.stringify(got.filter(m => m.t !== 'roster'));
    };
    expect(play()).toBe(play());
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
