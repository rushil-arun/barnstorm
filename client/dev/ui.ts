/** /client/dev/ui.html?s=menu|loading|lobby|guest|settings|controls|pause|hud|low|scope|held|dead|countdown|won|lost|board|end|sounds   (&bar to show buttons) */
import { createUI } from '../ui/index.ts';
import { createAudio, RECIPES, renderSound } from '../audio.ts';
import type { HudState, Sound } from '../api.ts';
import type { RosterEntry } from '../../shared/protocol.ts';
const q = new URLSearchParams(location.search),
  s = q.get('s') ?? 'menu',
  log = (...a: unknown[]) => console.log('[ui]', ...a),
  audio = createAudio();
const ui = createUI({
  join: (...a) => log('join', ...a),
  leave: () => log('leave'),
  team: t => log('team', t),
  ready: r => log('ready', r),
  bots: b => log('bots', b),
  start: () => log('start'),
  resume: () => {
    log('resume');
    ui.paused(false);
  },
  settings: x => {
    log('settings', JSON.stringify(x));
    audio.volume(x.volume);
  },
});
const P = (id: number, name: string, team: 0 | 1, o: Partial<RosterEntry> = {}): RosterEntry => ({
  id,
  name,
  team,
  ready: false,
  bot: false,
  host: false,
  kills: 0,
  deaths: 0,
  dmg: 0,
  ping: 24,
  ...o,
});
const roster = [
  P(1, 'Rowan', 0, { host: true, ready: true, kills: 7, deaths: 3, dmg: 812 }),
  P(2, '<img src=x onerror=alert(1)>', 0, { kills: 2, deaths: 4, dmg: 344, ping: 61 }),
  P(3, 'Sixteen_chars_ok', 1, { ready: true, kills: 5, deaths: 5, dmg: 640, ping: 38 }),
  P(4, 'Hollis', 1, { bot: true, kills: 3, deaths: 4, dmg: 402 }),
];
const H: HudState = {
  hp: 86,
  weapon: 'rifle',
  ammo: 9,
  reserve: 48,
  left: [57, 0, 63, 0, 2, 120],
  spread: 0.028,
  ads: 0,
  reload: 0,
  score: [3, 2],
  myTeam: 0,
  round: 6,
  timeLeft: 83,
  alive: [2, 1],
  prompt: null,
  held: null,
  heldHp: 1,
  using: 0,
  useful: true,
  yaw: 0.6,
  scoped: false,
  spectating: null,
};
const hud = (o: Partial<HudState> = {}) => {
  ui.game();
  ui.hud({ ...H, ...o });
};
const feed = () => {
  ui.kill('Rowan', 'Hollis', 'rifle', true, 0, true);
  ui.kill('Sixteen_chars_ok', '<b>bold</b>', 'prop', false, 1, false);
  ui.kill('', 'Hollis', 'fall', false, -1, false);
};
ui.loaded();
if (s !== 'menu') ui.lobby('KRTW', 2, roster, 1, true, 'hard');
const S: Record<string, () => void> = {
  menu: () => ui.menu(),
  loading: () => ui.loading(0.62, 'Loading barn'),
  lobby: () => ui.lobby('KRTW', 2, roster, 1, true, 'hard'),
  guest: () => ui.lobby('KRTW', 3, roster, 2, true, 'medium'),
  settings: () => {
    ui.menu();
    click('Settings');
  },
  controls: () => {
    ui.menu();
    click('Controls');
  },
  pause: () => {
    hud();
    ui.paused(true);
  },
  hud: () => {
    hud({ prompt: 'E  Pick up ladder' });
    feed();
    ui.stats({ fps: 60, ping: 21, loss: 0.002, transport: 'WebRTC', draws: 214, tris: 1.42e6 });
  },
  low: () => {
    hud({ hp: 22, ammo: 0, weapon: 'shotgun', reload: 0.6, spread: 0.07, timeLeft: 7 });
    const f = () => {
      ui.damageFrom(0.9);
      ui.hitEnemy(3, 34, true, false);
      ui.hitEnemy(4, 100, false, true);
    };
    f();
    setInterval(f, 1200);
  },
  scope: () => hud({ scoped: true, ads: 1, spread: 0.001 }),
  held: () => hud({ held: 'ladder', heldHp: 0.6, prompt: 'F  Place ladder' }),
  dead: () => hud({ hp: 0, spectating: 'Sixteen_chars_ok' }),
  countdown: () => {
    hud();
    ui.phase('countdown', 6, [3, 4], -1, 0);
    ui.countdown(3);
    setInterval(() => ui.countdown(2), 1000);
  },
  won: () => {
    hud();
    ui.phase('roundEnd', 6, [4, 2], 0, 0);
  },
  lost: () => {
    hud();
    ui.phase('roundEnd', 6, [3, 3], 1, 0);
  },
  board: () => {
    hud();
    ui.scoreboard(true, roster, [3, 2], 0);
  },
  end: () => {
    hud();
    ui.matchEnd(true, roster, [5, 3], 0);
  },
  error: () => {
    ui.menu();
    ui.error('That room doesn’t exist. Check the code and try again.');
  },
};
const click = (t: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent === t && b.offsetParent)?.click();
S[s]?.();
const bar = document.getElementById('bar')!;
if (!q.has('bar') && s !== 'sounds') bar.className = 'off';
const add = (t: string, f: () => void) => {
  const b = document.createElement('button');
  b.textContent = t;
  b.onclick = f;
  bar.append(b);
};
for (const k of Object.keys(S)) add(k, S[k]);
for (const k of Object.keys(RECIPES) as Sound[])
  add('♪ ' + k, () => {
    audio.unlock();
    audio.play(k);
  });
add('♪ boom 40 m left', () => {
  audio.unlock();
  audio.play('boom', [-40, 0, 0]);
});
let z = false;
add('♪ zip loop', () => {
  audio.unlock();
  audio.loop('zip', (z = !z));
});
let w = false;
add('♪ wind loop', () => {
  audio.unlock();
  audio.loop('wind', (w = !w));
});
{
  const C = AudioContext;
  class T extends C {
    constructor(o?: AudioContextOptions) {
      super(o);
      (window as unknown as { ac: AudioContext }).ac = this;
    }
  }
  window.AudioContext = T;
}
/** Objective checks, since nobody is listening: peak, clipping, loudness, centroid, effective length, energy split. */
export async function audit() {
  const rows: Record<string, unknown>[] = [];
  for (const k of Object.keys(RECIPES) as Sound[])
    for (let i = 0; i < RECIPES[k].n; i++) {
      const b = await renderSound(k, i),
        d = b.getChannelData(0);
      let pk = 0,
        e = 0,
        bad = 0,
        tpk = 0;
      d.forEach((x, j) => {
        if (!Number.isFinite(x)) bad++;
        if (Math.abs(x) > pk) {
          pk = Math.abs(x);
          tpk = j;
        }
        e += x * x;
      });
      let acc = 0,
        t95 = 0;
      for (let j = 0; j < d.length; j++) {
        acc += d[j] * d[j];
        if (acc > e * 0.95) {
          t95 = j;
          break;
        }
      }
      const band = (f: number) => {
        let lp = 0,
          en = 0;
        const a = 1 - Math.exp((-2 * Math.PI * f) / 48000);
        for (const x of d) {
          lp += a * (x - lp);
          en += lp * lp;
        }
        return en / e;
      };
      rows.push({
        k,
        i,
        peak: +pk.toFixed(2),
        clip: d.filter(x => Math.abs(x) > 1).length,
        bad,
        rmsDb: +(10 * Math.log10(e / d.length)).toFixed(1),
        attackMs: +(tpk / 48).toFixed(1),
        t95ms: Math.round(t95 / 48),
        dur: RECIPES[k].dur,
        low250: +band(250).toFixed(2),
        endLevel: +Math.abs(d[d.length - 1]).toFixed(4),
        tail: +Math.max(...d.slice(-2400, -960).map(Math.abs)).toFixed(3),
      });
    }
  return rows;
}
Object.assign(window, { ui, audio, audit, S });
