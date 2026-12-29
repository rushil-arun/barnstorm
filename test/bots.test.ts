/** The bot tiers must differ in what matters: who wins. Whole matches run here, so they have their own file and run in parallel. */
import { beforeAll, expect, it } from 'vitest';
import { Bot } from '../server/bots.ts';
import { initPhysics } from '../server/physics.ts';
import { type Conn, Room } from '../server/room.ts';
import { rng } from '../shared/math.ts';
beforeAll(initPhysics);
const deaf: Conn = { send: () => undefined, sendFast: () => undefined };

it.each([
  ['medium', 'easy'],
  ['hard', 'medium'],
] as const)(
  '%s bots beat %s bots',
  (better, worse) => {
    const won = [0, 0];
    for (let k = 0; k < 3; k++) {
      const r = new Room(`T${k}`, 1, false),
        seats = [r.join('A', deaf)!, r.join('B', deaf)!];
      seats[0].bot = new Bot(rng(k * 7 + 1), better);
      seats[1].bot = new Bot(rng(k * 13 + 5), worse);
      r.startMatch();
      while (r.score[0] + r.score[1] < 5 && r.phase !== 'matchEnd') r.tick();
      for (const i of [0, 1]) won[i] += r.score[seats[i].team];
      r.dispose();
    }
    expect(won[0], won.join('-')).toBeGreaterThan(won[1] * 2);
  },
  30_000,
);
