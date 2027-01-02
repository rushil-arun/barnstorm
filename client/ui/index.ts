import './style.css';
import { parseRecord } from '../../shared/parse.ts';
import { MAC } from '../platform.ts';
import { Timers } from '../timers.ts';
import type { CreateUI, Quality, Settings, UI, UIHandlers } from '../api.ts';
import { BOT_LEVELS, type BotLevel, type Mode, type Phase, type RosterEntry } from '../../shared/protocol.ts';
import { MAX_HP, ROUNDS_TO_WIN } from '../../shared/constants.ts';
import { SLOTS, WEAPONS } from '../../shared/combat.ts';
import { type PropKind, propDef } from '../../shared/props.ts';
import { button, el, icon, Live, svg } from './dom.ts';

const timers = new Timers();
const KEY = 'toofan.settings';
const DEFAULTS: Settings = {
  name: '',
  sens: 1,
  adsSens: 0.8,
  verticalFovDeg: 64,
  quality: 'high',
  volume: 0.8,
  invertY: false,
  showStats: false,
};
const FARM_NAMES = [
  'Clover',
  'Haywire',
  'Barley',
  'Rusty',
  'Pitchfork',
  'Thistle',
  'Buckshot',
  'Tumbleweed',
  'Scarecrow',
  'Juniper',
];
const PROP_NAMES: Record<string, string> = {
  crate: 'Crate',
  crate_small: 'Small crate',
  military: 'Ammo crate',
  barrel: 'Steel barrel',
  barrel_red: 'Fuel barrel',
  wine_barrel: 'Wine barrel',
  propane: 'Propane tank',
  jerrycan: 'Jerrycan',
  ladder: 'Ladder',
  stepladder: 'Stepladder',
  hay: 'Hay bale',
  tyre: 'Tyre',
  bucket: 'Bucket',
  milk_crate: 'Milk crate',
  cardboard: 'Cardboard box',
  chair: 'Chair',
  plank: 'Plank',
  apple: 'Apple',
  potato: 'Potato',
  milk: 'Milk',
  pie: 'Apple pie',
  ammo: 'Ammo tin',
  shovel: 'Shovel',
  bomb: 'Bomb',
  grenade: 'Grenade',
};
const CONTROLS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Space', 'Jump'],
  ['Caps Lock', MAC ? 'Sprint, and again to stop' : 'Sprint while held'],
  ['Q', 'Crouch and stand up again, or slide while sprinting'],
  ['C', 'Crouch while held'],
  ['Left click', 'Fire, or throw what you carry'],
  ['Shift or right click', 'Aim while held'],
  ['R', 'Reload, eat food, open an ammo tin or dig'],
  ['E', 'Pick up, drop, or grab a zip line'],
  ['F', 'Place upright: ladders, bomb'],
  ['V', 'Kick'],
  [`1 – ${SLOTS.length} / wheel`, 'Switch weapon'],
  ['Tab', 'Scoreboard'],
  ['Esc', 'Pause'],
];
/** What the keys do with the thing in your hands. */
function heldHelp(kind: PropKind, using: boolean, useful: boolean): string {
  const use = propDef(kind).use,
    food = kind !== 'ammo';
  if (use?.dig) {
    if (using) return 'Digging';
    return `${useful ? 'Hold R to dig' : 'Cannot dig here'}   Click to throw   E to drop`;
  }
  if (using) return food ? (kind === 'milk' ? 'Drinking' : 'Eating') : 'Taking ammo';
  const rest = 'Click to throw   E to drop';
  if (kind === 'bomb') return 'Click to arm and throw   F to plant   E to drop';
  if (!use) return `Click to throw   F to ${kind === 'ladder' ? 'stand it up' : 'place'}   E to drop`;
  if (!useful) return `${food ? 'You are not hurt' : 'Your ammo is full'}   ${rest}`;
  return `R to ${food ? (kind === 'milk' ? 'drink' : 'eat') : 'take ammo'}   ${rest}`;
}
const num = (x: unknown, a: number, b: number, d: number) =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(b, Math.max(a, x)) : d;
function loadSettings(): Settings {
  let s: Partial<Settings> = {};
  try {
    s = parseRecord(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* private mode or corrupt: use defaults */
  }
  return {
    name: typeof s.name === 'string' ? s.name.slice(0, 16) : '',
    sens: num(s.sens, 0.1, 4, 1),
    adsSens: num(s.adsSens, 0.1, 2, 0.8),
    verticalFovDeg: num(s.verticalFovDeg, 50, 85, 64),
    quality: (['low', 'medium', 'high', 'ultra'] as const).find(q => q === s.quality) ?? DEFAULTS.quality,
    volume: num(s.volume, 0, 1, 0.8),
    invertY: s.invertY === true,
    showStats: s.showStats === true,
  };
}

export const createUI: CreateUI = (h: UIHandlers): UI => {
  const root = document.getElementById('ui')!;
  root.replaceChildren();
  root.className = 'bs';
  const settings = loadSettings(),
    live = new Live();
  let mode: Mode = 2,
    code = '',
    me = -1,
    inGame = false,
    isPaused = false,
    back: (() => void) | null = null;
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* storage blocked */
    }
    h.settings(settings);
    live.cls(statsEl, 'on', 'statsOn', settings.showStats);
  };

  // ------------------------------------------------------------------ screens
  const screens = new Map<string, HTMLElement>();
  const screen = (id: string, cls: string, ...kids: Parameters<typeof el>[2][]) => {
    const s = el('section', 'screen ' + cls, ...kids);
    s.hidden = true;
    screens.set(id, s);
    root.append(s);
    return s;
  };
  const show = (id: string | null, focus?: HTMLElement) => {
    for (const [k, s] of screens) s.hidden = k !== id;
    if (id) (focus ?? screens.get(id)!.querySelector<HTMLElement>('[data-first]'))?.focus({ preventScroll: true });
  };
  const field = (label: string, input: HTMLElement) => el('label', 'field', el('span', '', label), input);
  const nameInput = () => {
    const i = el('input', 'text');
    i.maxLength = 16;
    i.placeholder = 'Optional';
    i.autocomplete = 'off';
    i.spellcheck = false;
    i.setAttribute('aria-label', 'Your name');
    i.value = settings.name;
    return i;
  };
  /** A blank name never blocks joining: it becomes a random farm name, which is then remembered. */
  const takeName = (i: HTMLInputElement): string => {
    const n = i.value.replace(/\s+/g, ' ').trim() || FARM_NAMES[Math.floor(Math.random() * FARM_NAMES.length)];
    settings.name = n;
    for (const x of [name1, name2, name3]) x.value = n;
    save();
    return n;
  };

  // HUD sits below every screen
  const hud = el('div', 'hud');
  hud.hidden = true;
  root.append(hud);
  const statsEl = el('div', 'stats');
  root.append(statsEl);
  if (settings.showStats) statsEl.classList.add('on');

  // loading
  const bar = el('i'),
    loadLabel = el('span', '', 'Starting'),
    loadPct = el('b', '', '0');
  screen(
    'loading',
    'loading',
    el('h1', 'logo', 'Toofan'),
    el('div', 'load', el('div', 'bar', bar), el('div', 'loadrow', loadLabel, loadPct)),
  );

  // main menu
  const name1 = nameInput();
  /** A row of options of which one is on. */
  const choice = <T>(label: string, options: [T, string][], first: T, pick: (v: T) => void) => {
    const row = el('div', 'modes');
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', label);
    const inputs = options.map(([v, name]) => {
      const r = el('input');
      r.type = 'radio';
      r.name = label;
      r.checked = v === first;
      r.setAttribute('aria-label', name);
      r.addEventListener('change', () => pick(v));
      row.append(el('label', '', r, el('span', '', name)));
      return r;
    });
    return { row, set: (v: T) => options.forEach(([o], i) => (inputs[i].checked = o === v)) };
  };
  const modes = choice<Mode>(
    'Match size',
    ([1, 2, 3] as const).map(m => [m, `${m}v${m}`]),
    mode,
    m => (mode = m),
  );
  const LEVELS = BOT_LEVELS.map(l => [l, l[0].toUpperCase() + l.slice(1)] as [BotLevel, string]);
  let level: BotLevel = 'medium';
  const menuLevel = choice('Bot skill', LEVELS, level, l => (level = l));
  const go = (how: 'create' | 'quick' | 'practice') => {
    h.join(how, mode, takeName(name1), undefined, level);
  };
  const codeIn = el('input', 'text code');
  codeIn.maxLength = 4;
  codeIn.placeholder = 'Code';
  codeIn.autocomplete = 'off';
  codeIn.spellcheck = false;
  codeIn.setAttribute('aria-label', 'Room code');
  codeIn.addEventListener('input', () => {
    codeIn.value = codeIn.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    joinBtn.disabled = codeIn.value.length < 4;
  });
  const joinBtn = button('ghost', 'Join', () => {
    if (codeIn.value.length === 4) h.join('code', mode, takeName(name1), codeIn.value, level);
  });
  joinBtn.disabled = true;
  codeIn.addEventListener('keydown', e => {
    if (e.key === 'Enter') joinBtn.click();
  });
  const quick = button('primary', 'Quick match', () => go('quick'));
  name1.addEventListener('keydown', e => {
    if (e.key === 'Enter') quick.click();
  });
  const menuEl = screen(
    'menu',
    'menu',
    el(
      'div',
      'menucol',
      el('h1', 'logo', 'Toofan'),
      el('p', 'tag', 'One farm. Two teams. Pick up whatever’s closest.'),
      field('Name', name1),
      el('div', 'field', el('span', '', 'Match size'), modes.row),
      quick,
      button('ghost', 'Create private room', () => go('create')),
      el('div', 'joinrow', codeIn, joinBtn),
      el('div', 'field', el('span', '', 'Bots'), menuLevel.row),
      button('ghost', 'Practice against bots', () => go('practice')),
      el(
        'nav',
        'links',
        button('link', 'Settings', () => openSub('settings', () => show('menu'))),
        button('link', 'Controls', () => openSub('controls', () => show('menu'))),
      ),
    ),
  );
  void menuEl;

  // invited by link
  const name2 = nameInput(),
    invCode = el('b', 'bigcode');
  const joinInvite = button('primary', 'Join match', () => {
    h.join('code', mode, takeName(name2), code, level);
  });
  name2.addEventListener('keydown', e => {
    if (e.key === 'Enter') joinInvite.click();
  });
  name2.dataset.first = '';
  screen(
    'invite',
    'menu',
    el(
      'div',
      'menucol',
      el('h1', 'logo', 'Toofan'),
      el('p', 'tag', 'You’ve been invited to room'),
      invCode,
      field('Name', name2),
      joinInvite,
      el(
        'nav',
        'links',
        button('link', 'Go to main menu', () => {
          dropInvite();
          show('menu');
        }),
      ),
    ),
  );
  const dropInvite = () => {
    invited = '';
    const u = new URL(location.href);
    u.searchParams.delete('room');
    history.replaceState(null, '', u);
  };
  let invited = (new URLSearchParams(location.search).get('room') ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
  if (invited.length !== 4) invited = '';

  // lobby
  const lobCode = el('b', 'bigcode'),
    lobMode = el('span', 'dim'),
    cols = [el('ul', 'team t0'), el('ul', 'team t1')],
    heads = [el('span', 'count'), el('span', 'count')];
  const linkBox = el('input', 'text link');
  linkBox.readOnly = true;
  linkBox.hidden = true;
  linkBox.setAttribute('aria-label', 'Invite link');
  let copyTimer = () => {};
  const copy = button('ghost', 'Copy invite link', () => void copyInvite());
  const copyInvite = async () => {
    const u = new URL(location.origin + location.pathname);
    u.searchParams.set('room', code);
    let ok = false;
    try {
      await navigator.clipboard.writeText(u.href);
      ok = true;
    } catch {
      linkBox.hidden = false;
      linkBox.value = u.href;
      linkBox.focus();
      linkBox.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
    }
    copy.textContent = ok ? 'Link copied' : 'Press ⌘C to copy';
    if (ok) linkBox.hidden = true;
    copyTimer();
    copyTimer = timers.after(2200, () => {
      copy.textContent = 'Copy invite link';
    });
  };
  let myTeam: 0 | 1 = 0,
    myReady = false,
    botsOn = false;
  const switchBtn = button('ghost', 'Switch team', () => h.team(myTeam ? 0 : 1)),
    readyBtn = button('primary', 'Ready', () => h.ready(!myReady));
  readyBtn.dataset.first = '';
  const botBox = el('input');
  botBox.type = 'checkbox';
  botBox.addEventListener('change', () => h.bots(botBox.checked, level));
  const lobLevel = choice('Bot skill in this room', LEVELS, level, l => h.bots(botBox.checked, l));
  const botRow = el('label', 'check', botBox, el('i'), el('span', '', 'Fill empty spots with bots')),
    startBtn = button('primary', 'Start match', () => h.start()),
    wait = el('p', 'dim', 'Waiting for the host to start');
  screen(
    'lobby',
    'lobby',
    el(
      'div',
      'lobbox',
      el(
        'header',
        '',
        el('div', '', el('span', 'dim', 'Room code'), lobCode),
        el('div', 'invite', lobMode, copy, linkBox),
      ),
      el(
        'div',
        'teams',
        el('div', '', el('h2', 't0', 'Barn', heads[0]), cols[0]),
        el('div', '', el('h2', 't1', 'Silo', heads[1]), cols[1]),
      ),
      botRow,
      lobLevel.row,
      el(
        'footer',
        '',
        button('link', 'Leave', () => h.leave()),
        el('span', 'grow'),
        wait,
        switchBtn,
        readyBtn,
        startBtn,
      ),
    ),
  );

  // pause
  const resume = button('primary', 'Click to resume', () => h.resume());
  resume.dataset.first = '';
  screen(
    'pause',
    'pause',
    el(
      'div',
      'menucol',
      el('h2', 'title', 'Paused'),
      el('p', 'tag', 'The match keeps going while you’re here.'),
      resume,
      button('ghost', 'Settings', () => openSub('settings', () => show('pause'))),
      button('ghost', 'Controls', () => openSub('controls', () => show('pause'))),
      button('ghost', 'Leave match', () => h.leave()),
    ),
  );

  // settings + controls (opened from menu or pause)
  const name3 = nameInput();
  name3.addEventListener('change', () => {
    if (name3.value.trim()) takeName(name3);
  });
  const slider = (
    label: string,
    key: 'sens' | 'adsSens' | 'verticalFovDeg' | 'volume',
    a: number,
    b: number,
    step: number,
    fmt: (v: number) => string,
  ) => {
    const i = el('input'),
      o = el('output', '', fmt(settings[key]));
    i.type = 'range';
    i.min = String(a);
    i.max = String(b);
    i.step = String(step);
    i.value = String(settings[key]);
    const paint = () => i.style.setProperty('--f', `${((+i.value - a) / (b - a)) * 100}%`);
    paint();
    i.addEventListener('input', () => {
      settings[key] = +i.value;
      o.textContent = fmt(+i.value);
      paint();
      save();
    });
    return el('label', 'row', el('span', '', label), i, o);
  };
  const toggle = (label: string, key: 'invertY' | 'showStats') => {
    const i = el('input');
    i.type = 'checkbox';
    i.checked = settings[key];
    i.addEventListener('change', () => {
      settings[key] = i.checked;
      save();
    });
    return el('label', 'check', i, el('i'), el('span', '', label));
  };
  const qual = el('div', 'modes');
  qual.setAttribute('role', 'radiogroup');
  qual.setAttribute('aria-label', 'Graphics quality');
  for (const q of ['low', 'medium', 'high', 'ultra'] as Quality[]) {
    const r = el('input');
    r.type = 'radio';
    r.name = 'quality';
    r.checked = settings.quality === q;
    r.addEventListener('change', () => {
      settings.quality = q;
      save();
    });
    qual.append(el('label', '', r, el('span', '', q[0].toUpperCase() + q.slice(1))));
  }
  const closeSub = () => {
    const b = back;
    back = null;
    b?.();
  };
  const openSub = (id: string, ret: () => void) => {
    back = ret;
    show(id);
  };
  const done = () => {
    const b = button('primary', 'Done', closeSub);
    b.dataset.first = '';
    return b;
  };
  screen(
    'settings',
    'sub',
    el(
      'div',
      'panel',
      el('h2', 'title', 'Settings'),
      el('div', 'row', el('span', '', 'Name'), name3),
      slider('Mouse sensitivity', 'sens', 0.1, 4, 0.05, v => v.toFixed(2)),
      slider('Aiming sensitivity', 'adsSens', 0.1, 2, 0.05, v => v.toFixed(2)),
      slider('Field of view', 'verticalFovDeg', 50, 85, 1, v => `${v}°`),
      slider('Volume', 'volume', 0, 1, 0.01, v => `${Math.round(v * 100)}%`),
      el('div', 'row', el('span', '', 'Graphics'), qual),
      toggle('Invert vertical look', 'invertY'),
      toggle('Show performance stats', 'showStats'),
      done(),
    ),
  );
  screen(
    'controls',
    'sub',
    el(
      'div',
      'panel',
      el('h2', 'title', 'Controls'),
      el('dl', 'keys', ...CONTROLS.flatMap(([k, d]) => [el('dt', '', k), el('dd', '', d)])),
      el('p', 'dim', 'Ctrl also crouches, but Ctrl+W closes the browser tab. Q is safer.'),
      done(),
    ),
  );
  root.addEventListener('keydown', e => {
    if (e.key === 'Escape' && back) {
      e.stopPropagation();
      closeSub();
    }
  });

  // match end
  const endTitle = el('h2', 'result'),
    endScore = el('p', 'endscore'),
    endBoard = el('div', 'board');
  screen('end', 'end', el('div', 'endbox', endTitle, endScore, endBoard, el('p', 'dim', 'Returning to the lobby')));

  // ------------------------------------------------------------------ HUD
  const cross = el('div', 'cross', el('i', 'u'), el('i', 'd'), el('i', 'l'), el('i', 'r'), el('b')),
    marker = svg('viewBox="0 0 40 40"><path d="M7 7l8 8M33 7l-8 8M7 33l8-8M33 33l-8-8"/>', 'marker');
  const scope = el(
    'div',
    'scope',
    svg(
      'viewBox="-100 -100 200 200"><path class="thick" d="M-100 0H-34M34 0H100M0 100V34"/><path d="M-34 0H-2M2 0H34M0 34V2M0-2V-100M-6 12H6M-4 22H4M-22-2.500V2.500M22-2.500V2.500"/><circle r=".9"/>',
      'reticle',
    ),
  );
  // Beside the crosshair rather than over the victim, so a hit through a wall never reveals where they are.
  const dealt = el('div', 'dealt'),
    dealtTo = new Map<number, { n: HTMLElement; sum: number; expire: () => void }>();
  const dmgRing = el('div', 'dmg'),
    arcs = Array.from({ length: 5 }, () => {
      const a = el('i');
      dmgRing.append(a);
      return a;
    });
  let arcN = 0;
  const sA = el('b', 't0'),
    sB = el('b', 't1'),
    pipsA = el('div', 'pips'),
    pipsB = el('div', 'pips'),
    timer = el('span', 'timer'),
    roundEl = el('span', 'round');
  const strip = el('div', 'strip');
  for (let i = -4; i <= 12; i++)
    strip.append(el('span', i % 2 ? '' : 'c', ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][((i % 8) + 8) % 8]));
  const top = el(
      'div',
      'top',
      el('div', 'side a', pipsA, sA),
      el('div', 'mid', timer, roundEl),
      el('div', 'side b', sB, pipsB),
    ),
    compass = el('div', 'compass', strip);
  const hpNum = el('b'),
    hpBar = el('i'),
    hpLag = el('u'),
    hpBox = el('div', 'hp', hpNum, el('div', 'hpbar', hpLag, hpBar));
  const ammoN = el('b'),
    ammoR = el('span'),
    wName = el('div', 'wname'),
    slotN = SLOTS.map(() => el('span', 'n'));
  const slots = SLOTS.map((s, i) => el('li', '', el('em', '', String(i + 1)), icon(s), slotN[i])),
    ammoBox = el('div', 'ammo', wName, el('div', 'count', ammoN, ammoR), el('ol', 'slots', ...slots));
  const heldName = el('span'),
    heldBar = el('i'),
    heldKeys = el('small'),
    heldBox = el('div', 'held', el('div', 'hrow', icon('prop'), heldName), el('div', 'hbar', heldBar), heldKeys);
  const promptKey = el('kbd'),
    promptTxt = el('span'),
    prompt = el('div', 'prompt', promptKey, promptTxt),
    reload = svg(
      'viewBox="0 0 48 48"><circle class="bg" cx="24" cy="24" r="21"/><circle class="fg" cx="24" cy="24" r="21" pathLength="100"/>',
      'reload',
    ),
    reloadArc = reload.querySelector<SVGCircleElement>('.fg')!;
  const feed = el('ul', 'feed'),
    spect = el('div', 'spect'),
    banner = el('div', 'banner'),
    count = el('div', 'countnum'),
    hurtEdge = el('div', 'edge');
  const boardBox = el('div', 'tabboard');
  boardBox.hidden = true;
  const toast = el('div', 'toast');
  toast.setAttribute('role', 'alert');
  banner.setAttribute('role', 'status');
  hud.append(
    hurtEdge,
    scope,
    dmgRing,
    cross,
    marker,
    dealt,
    reload,
    compass,
    top,
    hpBox,
    ammoBox,
    heldBox,
    prompt,
    feed,
    spect,
    banner,
    count,
    boardBox,
  );
  root.append(toast);
  const restart = (n: Element, cls: string) => {
    for (const a of n.getAnimations()) a.cancel();
    n.classList.remove(cls);
    void (n as HTMLElement).offsetWidth;
    n.classList.add(cls);
  };
  let hpLagT = () => {},
    bannerT = () => {},
    toastT = () => {};
  const pips = (box: HTMLElement, key: string, n: number) => {
    if (!live.is(key, n)) return;
    box.replaceChildren(...Array.from({ length: Math.max(n, +mode) }, (_, i) => el('i', i < n ? 'on' : '')));
  };
  const say = (big: string, small: string, cls: string, ms: number) => {
    banner.className = 'banner on ' + cls;
    banner.replaceChildren(el('strong', '', big), el('span', '', small));
    bannerT();
    bannerT = timers.after(ms, () => {
      banner.className = 'banner';
    });
  };

  const fillBoard = (box: HTMLElement, players: RosterEntry[], score: [number, number], mine: 0 | 1) => {
    const order: (0 | 1)[] = mine ? [1, 0] : [0, 1];
    box.replaceChildren(
      ...order.map(t => {
        const body = el('tbody');
        for (const p of players.filter(p => p.team === t).sort((a, b) => b.kills - a.kills || b.dmg - a.dmg)) {
          const n = el('th', '', p.name);
          n.scope = 'row';
          body.append(
            el(
              'tr',
              p.id === me ? 'me' : '',
              n,
              el('td', '', String(p.kills)),
              el('td', '', String(p.deaths)),
              el('td', '', String(Math.round(p.dmg))),
              el('td', 'ping', p.bot ? 'Bot' : `${Math.round(p.ping)} ms`),
            ),
          );
        }
        return el(
          'table',
          't' + t,
          el(
            'thead',
            '',
            el(
              'tr',
              '',
              el('th', '', t === mine ? 'Your team' : 'Enemy team', el('b', '', String(score[t]))),
              ...['Kills', 'Deaths', 'Damage', 'Ping'].map(x => el('td', '', x)),
            ),
          ),
          body,
        );
      }),
    );
  };
  const relTeam = (team: number, mine: number) => (team === mine ? 'ally' : 'foe');

  const ui: UI = {
    settings,
    loading(f, label) {
      if (screens.get('loading')!.hidden) show('loading');
      bar.style.transform = `scaleX(${Math.min(1, Math.max(0, f))})`;
      loadPct.textContent = `${Math.round(f * 100)}`;
      loadLabel.textContent = label;
    },
    loaded() {
      const s = screens.get('loading')!;
      if (!s.hidden) {
        s.classList.add('out');
        timers.after(500, () => {
          s.hidden = true;
          s.classList.remove('out');
        });
      }
    },
    menu() {
      inGame = isPaused = false;
      hud.hidden = true;
      if (invited) {
        code = invited;
        invCode.textContent = invited;
        show('invite');
      } else show('menu', settings.name ? quick : name1);
    },
    lobby(c, m, players, id, bots, botLevel) {
      if (invited) dropInvite();
      const fresh = screens.get('lobby')!.hidden;
      code = c;
      mode = m;
      me = id;
      inGame = isPaused = false;
      hud.hidden = true;
      back = null;
      lobCode.textContent = c;
      lobMode.textContent = `${m}v${m}, first to ${ROUNDS_TO_WIN}`;
      const mine = players.find(p => p.id === id),
        host = !!mine?.host;
      myTeam = mine?.team ?? 0;
      root.dataset.team = String(myTeam);
      myReady = mine?.ready ?? false;
      botsOn = bots;
      for (const t of [0, 1] as const) {
        const l = players.filter(p => p.team === t);
        heads[t].textContent = `${l.length}/${m}`;
        cols[t].replaceChildren(
          ...l.map(p =>
            el(
              'li',
              p.id === id ? 'me' : '',
              el('i', p.ready || p.bot ? 'dot on' : 'dot'),
              el('span', 'nm', p.name),
              el(
                'small',
                '',
                [p.id === id && 'You', p.host && 'Host', p.bot && 'Bot'].filter(Boolean).join(', ') ||
                  (p.ready ? 'Ready' : 'Not ready'),
              ),
            ),
          ),
          ...Array.from({ length: Math.max(0, m - l.length) }, () =>
            el('li', 'open', bots ? 'Bot joins here' : 'Open spot'),
          ),
        );
      }
      switchBtn.disabled = players.filter(p => p.team !== myTeam && !p.bot).length >= m;
      readyBtn.textContent = myReady ? 'Not ready' : 'Ready';
      readyBtn.className = myReady || host ? 'ghost' : 'primary';
      botRow.hidden = startBtn.hidden = !host;
      wait.hidden = host;
      botBox.checked = botsOn;
      level = botLevel;
      lobLevel.set(level);
      menuLevel.set(level);
      lobLevel.row.hidden = !host || !bots;
      startBtn.disabled = !bots && [0, 1].some(t => !players.some(p => p.team === t));
      startBtn.title = startBtn.disabled ? 'Each team needs a player, or turn on bots' : '';
      if (fresh) show('lobby', host ? copy : readyBtn);
    },
    game() {
      inGame = true;
      isPaused = false;
      back = null;
      hud.hidden = false;
      live.clear();
      feed.replaceChildren();
      boardBox.hidden = true;
      show(null);
      (document.activeElement as HTMLElement | null)?.blur();
    },
    paused(on) {
      if (!inGame || on === isPaused) return;
      isPaused = on;
      back = null;
      show(on ? 'pause' : null);
      if (!on) (document.activeElement as HTMLElement | null)?.blur();
    },
    error(msg) {
      toast.textContent = msg;
      toast.classList.add('on');
      toastT();
      toastT = timers.after(5000, () => toast.classList.remove('on'));
    },

    hud(s) {
      const hp = Math.max(0, Math.ceil(s.hp)),
        dead = hp <= 0;
      if (live.is('hp', hp)) {
        hpNum.textContent = String(hp);
        hpBar.style.transform = `scaleX(${hp / MAX_HP})`;
        hpLagT();
        hpLagT = timers.after(250, () => {
          hpLag.style.transform = `scaleX(${hp / MAX_HP})`;
        });
        hpBox.classList.toggle('low', hp <= 30 && !dead);
        hurtEdge.classList.toggle('on', hp <= 30 && !dead);
      }
      live.cls(hpBox, 'off', 'dead1', dead);
      live.cls(ammoBox, 'off', 'dead2', dead || !!s.held);
      if (live.is('w', s.weapon)) {
        wName.textContent = WEAPONS[s.weapon].name;
        slots.forEach((n, i) => n.classList.toggle('on', SLOTS[i] === s.weapon));
        ammoBox.classList.toggle('melee', s.weapon === 'hatchet');
      }
      if (live.is('team', s.myTeam)) root.dataset.team = String(s.myTeam);
      const nade = s.weapon === 'grenade';
      live.text(ammoN, 'ammo', s.ammo);
      live.text(ammoR, 'res', nade ? '' : s.reserve);
      SLOTS.forEach((w, i) => {
        if (!WEAPONS[w].mag) return; // the hatchet never runs out
        live.text(slotN[i], `left${w}`, s.left[i]);
        live.cls(slots[i], 'empty', `none${w}`, s.left[i] <= 0);
      });
      live.cls(ammoN, 'low', 'lowAmmo', !nade && s.ammo <= Math.ceil(WEAPONS[s.weapon].mag * 0.25));
      // crosshair: real cone size on screen
      const px =
        Math.round((Math.tan(s.spread) / Math.tan((settings.verticalFovDeg * Math.PI) / 360)) * innerHeight) / 2;
      live.css(cross, '--g', 'gap', `${Math.min(140, 3 + px)}px`);
      live.cls(cross, 'dot', 'dot', !!s.held || s.weapon === 'hatchet' || nade);
      live.cls(cross, 'off', 'xoff', dead || s.scoped || (s.ads > 0.6 && !s.held));
      live.cls(scope, 'on', 'scoped', s.scoped && !dead);
      live.cls(reload, 'on', 'rel', s.reload > 0);
      if (s.reload > 0) live.css(reloadArc, 'stroke-dashoffset', 'relv', String(Math.round(100 - s.reload * 100)));
      const [a, b]: [0 | 1, 0 | 1] = s.myTeam ? [1, 0] : [0, 1];
      live.text(sA, 'sa', s.score[a]);
      live.text(sB, 'sb', s.score[b]);
      pips(pipsA, 'pa', s.alive[a]);
      pips(pipsB, 'pb', s.alive[b]);
      const t = Math.max(0, Math.ceil(s.timeLeft));
      live.text(timer, 't', `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`);
      live.cls(timer, 'low', 'tl', t <= 10 && t > 0);
      live.text(roundEl, 'r', `Round ${s.round}`);
      const deg = ((((-s.yaw * 180) / Math.PI) % 360) + 360) % 360;
      live.css(strip, 'transform', 'cmp', `translateX(${(-(deg / 45 + 4.5) * 5).toFixed(2)}rem)`);
      if (live.is('prompt', s.prompt)) {
        prompt.classList.toggle('on', !!s.prompt);
        if (s.prompt) {
          const m = /^(\S{1,5})\s{2,}(.+)$/.exec(s.prompt);
          promptKey.hidden = !m;
          promptKey.textContent = m?.[1] ?? '';
          promptTxt.textContent = m?.[2] ?? s.prompt;
        }
      }
      if (live.is('held', s.held)) {
        heldBox.classList.toggle('on', !!s.held);
        if (s.held) heldName.textContent = PROP_NAMES[s.held] ?? s.held;
      }
      if (s.held) {
        live.text(heldKeys, 'heldKeys', heldHelp(s.held, s.using > 0, s.useful));
        const bar = s.using > 0 ? s.using : s.heldHp;
        live.css(heldBar, 'transform', 'hhp', `scaleX(${Math.max(0, Math.min(1, bar)).toFixed(2)})`);
      }
      if (live.is('spec', s.spectating)) {
        spect.classList.toggle('on', s.spectating !== null);
        spect.replaceChildren(
          ...(s.spectating === null ? [] : [el('span', '', 'Spectating'), el('b', '', s.spectating)]),
        );
      }
    },
    phase(p: Phase, round, score, winner, mine) {
      count.classList.remove('on');
      if (p === 'countdown')
        say(
          `Round ${round}`,
          score[mine] === ROUNDS_TO_WIN - 1
            ? 'Win this one to take the match'
            : score[mine ? 0 : 1] === ROUNDS_TO_WIN - 1
              ? 'Lose this one and it’s over'
              : `First to ${ROUNDS_TO_WIN}`,
          '',
          3600,
        );
      else if (p === 'roundEnd') {
        const won = winner === mine;
        say(
          winner < 0 ? 'Draw' : won ? 'Round won' : 'Round lost',
          `${score[mine]} – ${score[mine ? 0 : 1]}`,
          winner < 0 ? '' : won ? 'win' : 'lose',
          3600,
        );
      } else if (p === 'live') banner.className = 'banner';
    },
    countdown(n) {
      if (n <= 0) {
        count.textContent = 'Go';
        restart(count, 'on');
        timers.after(700, () => count.classList.remove('on'));
      } else {
        count.textContent = String(n);
        restart(count, 'on');
      }
    },
    hitEnemy(victim, dmg, head, kill) {
      marker.classList.toggle('head', head);
      marker.classList.toggle('kill', kill);
      restart(marker, 'on');
      const old = dealtTo.get(victim),
        n = old?.n ?? el('b'),
        sum = (old?.sum ?? 0) + dmg;
      old?.expire();
      if (!old) dealt.append(n);
      n.textContent = String(sum);
      n.classList.toggle('kill', kill);
      restart(n, 'on');
      const expire = timers.after(1000, () => {
        n.remove();
        dealtTo.delete(victim);
      });
      dealtTo.set(victim, { n, sum, expire });
    },
    damageFrom(angle) {
      const a = arcs[arcN++ % arcs.length];
      a.style.setProperty('--a', `${angle}rad`);
      restart(a, 'on');
    },
    kill(killer, victim, cause, head, team, mine) {
      const li = el('li', mine ? 'mine' : '');
      if (killer && killer !== victim) li.append(el('b', team < 0 ? '' : 't' + team, killer));
      li.append(icon(cause));
      if (head)
        li.append(
          svg('viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/><path d="M12 1v7M12 16v7M1 12h7M16 12h7"/>', 'hs'),
        );
      li.append(el('b', team < 0 || killer === victim ? '' : 't' + (team ? 0 : 1), victim));
      feed.append(li);
      while (feed.children.length > 5) feed.firstElementChild!.remove();
      timers.after(5500, () => li.classList.add('out'));
      timers.after(6000, () => li.remove());
    },
    scoreboard(on, players, score, mine) {
      boardBox.hidden = !on;
      if (on) fillBoard(boardBox, players, score, mine);
    },
    matchEnd(won, players, score, mine) {
      boardBox.hidden = true;
      back = null;
      endTitle.textContent = won ? 'Victory' : 'Defeat';
      endTitle.className = 'result ' + relTeam(won ? mine : -1, mine);
      endScore.textContent = `${score[mine]} – ${score[mine ? 0 : 1]}`;
      fillBoard(endBoard, players, score, mine);
      isPaused = false;
      inGame = false;
      hud.hidden = true;
      show('end');
    },
    stats(s) {
      if (settings.showStats)
        live.text(
          statsEl,
          'stats',
          `${Math.round(s.fps)} fps   ${Math.round(s.ping)} ms   ${(s.loss * 100).toFixed(1)}% loss   ${s.transport}   ${s.draws} draws   ${(s.tris / 1e6).toFixed(2)}M tris`,
        );
    },
  };
  return ui;
};
