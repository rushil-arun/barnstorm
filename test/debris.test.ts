/** Debris must never come to rest on thin air: seeded blasts, then the support of whatever settled is destroyed too. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createDebris } from '../client/env/debris.ts';
import { buildMap, type Mat, NOT_DRAWN } from '../shared/map.ts';
import { rng } from '../shared/math.ts';
import { World } from '../shared/world.ts';

const map = buildMap(),
  solid = map.pieces.filter(p => !NOT_DRAWN.has(p.mat)),
  looks = Object.fromEntries(solid.map(p => [p.mat, new THREE.Material()])) as Record<Mat, THREE.Material>;

describe('debris', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('never rests on thin air (seed %i)', seed => {
    const R = rng(seed),
      world = new World(map),
      debris = createDebris(map, world, looks),
      high = solid.filter(p => p.p[1] > 3);
    const blast = (radius: number) => {
      const c = high[Math.floor(R() * high.length)].p,
        ids = solid
          .filter(p => world.alive[p.id] && Math.hypot(p.p[0] - c[0], p.p[1] - c[1], p.p[2] - c[2]) < radius)
          .map(p => p.id);
      for (const id of ids) world.alive[id] = 0;
      debris.wake(new Set(ids));
      ids.forEach((id, i) => (i % 3 ? debris.shatter(id, c, 0.8, 0.5) : debris.topple(id)));
    };
    for (let round = 0; round < 6; round++) {
      blast(1.5 + R() * 3);
      for (let i = 0; i < 90 + R() * 120; i++) debris.tick(1 / 60);
      expect(debris.hanging()).toBe(0);
    }
  });
  it('drops a chunk when the piece under it is destroyed', () => {
    const world = new World(map),
      debris = createDebris(map, world, looks),
      roof = solid.filter(p => p.mat === 'floor' && p.p[1] > 2);
    for (const p of roof) debris.shatter(p.id, [p.p[0], p.p[1] - 1, p.p[2]], 0.1, 1); // the pieces stay, so chunks land on them
    for (let i = 0; i < 240; i++) debris.tick(1 / 60);
    for (const p of roof) world.alive[p.id] = 0;
    expect(debris.hanging()).toBeGreaterThan(0); // the measure itself can fail
    debris.wake(new Set(roof.map(p => p.id)));
    for (let i = 0; i < 180; i++) debris.tick(1 / 60);
    expect(debris.hanging()).toBe(0);
  });
});
