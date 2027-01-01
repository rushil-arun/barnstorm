/** The bot tiers must differ in what matters: who wins. Whole matches run here, so they have their own file and run in parallel. */
import { beforeAll, expect, it } from 'vitest';
import { Bot } from '../server/bots.ts';
import { initPhysics } from '../server/physics.ts';
import { type Conn, Room } from '../server/room.ts';
import { Sim } from '../server/sim.ts';
import { type V3, rng } from '../shared/math.ts';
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

/** A bot alone on the farm, hurt. Returns its health every second. */
const alone = (at: V3, hp: number, seconds: number, seed: number) => {
  const sim = new Sim(() => undefined),
    me = sim.addPlayer(0, 0),
    bot = new Bot(rng(seed), 'medium'),
    log: number[] = [];
  sim.live = true;
  sim.spawn(me, at, 0);
  bot.reset(0);
  me.hp = hp;
  for (let i = 1; i <= seconds * 60; i++) {
    sim.pushInputs(me, sim.tick, [bot.think(sim, me)]);
    sim.step();
    if (i % 60 === 0) log.push(me.hp);
  }
  const held = me.held;
  sim.dispose();
  return { log, held };
};
it('a hurt bot finds food and eats it, from anywhere on the farm', () => {
  const from: V3[] = [
    [-31, 0.02, 20],
    [31, 0.02, -22],
    [2, 0.02, 1],
    [-15, 0.02, 2],
    [17, 0.02, -9],
    [48, 0.02, 0],
  ];
  const fed = from.map((at, i) => alone(at, 30, 45, i + 1).log.at(-1)!);
  expect(fed.filter(hp => hp >= 60).length, fed.join()).toBeGreaterThanOrEqual(5);
});
it('a healthy bot leaves food alone', () => {
  expect(alone([2, 0.02, 1], 90, 20, 3).log.at(-1)).toBe(90);
});
