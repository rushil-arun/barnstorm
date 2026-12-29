/** Plays seeded all-bot matches flat out and reports balance and cost. Usage: tsx server/dev/bench.ts [mode] [matches] [seed] */
import type { Mode, ServerMsg } from '../../shared/protocol.ts';
import { initPhysics } from '../physics.ts';
import { type Conn, Room } from '../room.ts';

const [mode = '3', matches = '4', seed = 'A'] = process.argv.slice(2);
await initPhysics();
const wins = [0, 0],
  causes: Record<string, number> = {},
  rounds: number[] = [];
let shots = 0,
  hits = 0,
  timeouts = 0,
  grenades = 0,
  thrown = 0,
  ticks = 0,
  stuck = 0,
  samples = 0;
const start = performance.now();
for (let g = 0; g < Number(matches); g++) {
  const r = new Room(`${seed}${g}`, Number(mode) as Mode, false, false);
  const count = (m: ServerMsg) => {
    if (m.t === 'arm') grenades++;
    else if (m.t === 'unhold' && m.how === 'throw') thrown++;
    else if (m.t === 'shot' && m.w !== 'grenade') {
      shots++;
      if (m.hits.some(h => h.on === 'player')) hits++;
    } else if (m.t === 'die') causes[m.cause] = (causes[m.cause] ?? 0) + 1;
  };
  const watcher: Conn = { send: count, sendFast: () => {} };
  const me = r.join('watcher', watcher)!;
  // Replace the human seat with a bot, but keep its connection listening.
  r.handle(me.id, { t: 'bots', on: true, level: 'medium' });
  r.seatBot(me.id);
  r.startMatch();
  let phase = r.phase,
    live = 0;
  const last = new Map<number, number[]>();
  while (r.phase !== 'matchEnd' && live < 60 * 3600) {
    r.tick();
    ticks++;
    if (r.phase === 'live') live++;
    if (r.phase === 'live' && live % 60 === 0)
      for (const m of r.members.values()) {
        const p = m.player.move.p,
          l = last.get(m.id);
        if (m.player.alive && l) {
          samples++;
          if (Math.hypot(p[0] - l[0], p[2] - l[2]) < 0.15) stuck++;
        }
        last.set(m.id, [...p]);
      }
    if (phase === 'live' && r.phase !== 'live') {
      rounds.push(live / 60);
      if (live >= 120 * 60) timeouts++;
      if (r.winner !== -1) wins[r.winner]++;
      live = 0;
    }
    phase = r.phase;
  }
  r.dispose();
}
rounds.sort((a, b) => a - b);
const q = (f: number) => Math.round(rounds[Math.floor((rounds.length - 1) * f)]);
console.log(
  JSON.stringify({
    mode,
    rounds: rounds.length,
    seconds: { p10: q(0.1), p50: q(0.5), p90: q(0.9) },
    timeouts,
    wins,
    causes,
    grenades,
    propsThrown: thrown,
    hitPct: Math.round((100 * hits) / shots),
    stuckPct: +((100 * stuck) / samples).toFixed(1),
    msPerTick: +((performance.now() - start) / ticks).toFixed(3),
  }),
);
