import { rng } from '../shared/math.ts';
import { describe, expect, it } from 'vitest';
import { buildMap, BARN, HAYBARN, HOUSE, SILO } from '../shared/map.ts';
import { beyond } from '../shared/constants.ts';
import { World, makeBox } from '../shared/world.ts';
import { B, newMove, stepMove, type Input } from '../shared/movement.ts';
import { newArms, stepArms } from '../shared/combat.ts';
import { decodeInputs, decodeSnapshot, encodeInputs, encodeSnapshot, quantInput } from '../shared/protocol.ts';
import { PROPS, type PropKind } from '../shared/props.ts';
const map = buildMap(),
  inp = (buttons: number, yaw = 0, seq = 1): Input => ({ seq, buttons, yaw, pitch: 0, slot: 0 });
const run = (w: World, m: ReturnType<typeof newMove>, b: number, yaw: number, n: number) => {
  for (let i = 0; i < n; i++) stepMove(m, inp(b, yaw), w);
  return m;
};
describe('map', () => {
  it('is a sane size and in range', () => {
    expect(map.pieces.length).toBeLessThan(2500);
    expect(map.pieces.length).toBeGreaterThan(700);
    expect(map.pieces.every(p => p.h.every(x => x > 0) && p.p.every(Number.isFinite))).toBe(true);
    console.log('pieces', map.pieces.length, 'props', map.props.length);
  });
  it('spawns are clear and can move', () => {
    for (const s of map.spawns.flat()) {
      const w = new World(map),
        m = newMove(s.p);
      run(w, m, B.FWD, s.yaw, 60);
      expect(Math.hypot(m.p[0] - s.p[0], m.p[2] - s.p[2])).toBeGreaterThan(3.5);
      expect(m.p[1]).toBeLessThan(0.05);
    }
  });
});
describe('movement', () => {
  it('walls block, doors do not', () => {
    const w = new World(map);
    let m = run(w, newMove([BARN.x + 14, 0, BARN.z - 3]), B.FWD, Math.PI / 2, 240);
    expect(m.p[0]).toBeGreaterThan(BARN.x + BARN.w / 2);
    m = run(w, newMove([BARN.x + 14, 0, BARN.z]), B.FWD, Math.PI / 2, 150);
    expect(m.p[0]).toBeLessThan(BARN.x + BARN.w / 2 - 1);
  });
  it('aiming slows walking and stops sprinting', () => {
    const speed = (b: number) => {
      const m = run(new World(map), newMove(map.spawns[0][0].p), B.FWD | B.SPRINT | b, map.spawns[0][0].yaw, 60);
      return Math.hypot(m.v[0], m.v[2]);
    };
    expect(speed(B.ADS)).toBeLessThan(speed(0) * 0.6);
  });
  it('walks up the barn ramp and house stairs', () => {
    const w = new World(map);
    let m = run(w, newMove([BARN.x - BARN.w / 2 + 1.2, 0, BARN.z + 7]), B.FWD, 0, 170);
    expect(m.p[1]).toBeGreaterThan(BARN.loft - 0.1);
    m = run(w, newMove([HOUSE.x + HOUSE.w / 2 - 0.95, 0, HOUSE.z + 3.6]), B.FWD, 0, 110);
    expect(m.p[1]).toBeGreaterThan(HOUSE.floor - 0.1);
  });
  it('climbs the silo and rides the zip line to the house balcony', () => {
    const w = new World(map),
      m = run(w, newMove([SILO.x, 0, SILO.z + SILO.r + 1.2]), B.FWD, 0, 260);
    expect(m.p[1]).toBeGreaterThan(SILO.h - 0.1);
    expect(m.grounded).toBe(true);
    m.p = [SILO.x + 1.2, SILO.h + 0.13, SILO.z + 1.2];
    run(w, m, 0, 0, 5);
    stepMove(m, inp(B.USE), w);
    expect(m.zip).toBe(0);
    run(w, m, 0, 0, 200);
    expect(m.zip).toBe(-1);
    expect(m.grounded).toBe(true);
    expect(m.p[1]).toBeGreaterThan(HOUSE.floor - 0.1);
  });
  it('climbs to the hay barn loft and rides the zip line back to the yard', () => {
    const w = new World(map),
      m = run(w, newMove([HAYBARN.x + 1.6, 0, HAYBARN.z - 1]), B.FWD, Math.PI, 110);
    expect(m.p[1]).toBeGreaterThan(HAYBARN.loft - 0.1);
    expect(m.grounded).toBe(true);
    m.p = [HAYBARN.x, HAYBARN.loft + 0.07, HAYBARN.z + HAYBARN.l / 2 - 0.4];
    run(w, m, 0, 0, 5);
    stepMove(m, inp(B.USE), w);
    expect(m.zip).toBe(2);
    run(w, m, 0, 0, 300);
    expect(m.zip).toBe(-1);
    expect(m.p[0]).toBeLessThan(28);
    expect(m.p[1]).toBeLessThan(0.05);
  });
  it('climbs a stood-up carried ladder', () => {
    const w = new World(map);
    w.props.set(1, makeBox([-30, 1.7, 0], PROPS.ladder.h as never, [0, 0, 0, 1], -1, 1));
    const m = run(w, newMove([-30, 0, 1]), B.FWD, 0, 45);
    expect(m.p[1]).toBeGreaterThan(1.2);
  });
  // One assertion per walk: 160,000 expect() calls cost more than the simulation itself.
  it.each([1, 2, 3, 4])('random walk %i never escapes, sinks or produces NaN', seed => {
    const w = new World(map),
      r = rng(seed),
      m = newMove(map.spawns[seed % 2][seed % 3].p);
    let y = 0,
      bad: string | null = null;
    for (let i = 0; i < 10000 && !bad; i++) {
      if (i % 40 === 0) y = r() * 6.28;
      stepMove(m, inp((r() * 1200) | 0, y), w);
      const [px, py, pz] = m.p;
      if (!(beyond(px, pz) < 1 && py >= 0)) bad = `tick ${i}: ${m.p.join(', ')}`; // also true for NaN
    }
    expect(bad).toBeNull();
  });
});
describe('combat and wire format', () => {
  it('fires, empties and reloads', () => {
    const a = newArms(),
      m = newMove([0, 0, 0]);
    let n = 0;
    for (let i = 0; i < 200; i++) if (stepArms(a, inp(B.FIRE, 0, i), m, false)) n++;
    expect(n).toBe(12);
    for (let i = 0; i < 100; i++) stepArms(a, inp(0), m, false);
    expect(a.ammo[0]).toBe(12);
  });
  it('reaches full aim within a fifth of a second, and lets go as fast', () => {
    const a = newArms(),
      m = newMove([0, 0, 0]);
    for (let i = 0; i < 12; i++) stepArms(a, inp(B.ADS), m, false);
    expect(a.ads).toBe(1);
    for (let i = 0; i < 12; i++) stepArms(a, inp(0), m, false);
    expect(a.ads).toBe(0);
  });
  it('round-trips', () => {
    const i = [
      quantInput({ seq: 9, buttons: B.DROP | B.KICK | B.FWD, yaw: 3, pitch: -0.4, slot: 2 }),
      quantInput({ seq: 10, buttons: 1, yaw: -1, pitch: 1, slot: 0 }),
    ];
    expect(decodeInputs(encodeInputs(5, i)).inputs).toEqual(i);
    const kinds = Object.keys(PROPS) as PropKind[];
    const s = decodeSnapshot(
      encodeSnapshot({
        tick: 7,
        ack: 3,
        self: { move: newMove([1, 2, 3]), arms: newArms() },
        players: [
          {
            id: 1,
            flags: 3,
            p: [1, 2, 3],
            v: [0, 0, 1],
            yaw: 1,
            pitch: 0.2,
            h: 1.8,
            hp: 88,
            slot: 1,
            held: 4,
            heldKind: kinds[3],
          },
        ],
        props: [{ id: 300, p: [1, 1, 1], q: [0, 0, 0, 1] }],
      }),
    );
    expect(s.self!.move.p).toEqual([1, 2, 3]);
    expect(s.players[0].heldKind).toBe(kinds[3]);
    expect(s.props[0].id).toBe(300);
  });
});
