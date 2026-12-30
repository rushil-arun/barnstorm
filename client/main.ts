import * as THREE from 'three';
import { buildMap } from '../shared/map.ts';
import { loadAssets } from './assets.ts';
import { createEnvironment } from './env/index.ts';
import { createActors } from './actors/index.ts';
import { createAudio } from './audio.ts';
import { createUI } from './ui/index.ts';
import { Controls } from './input.ts';
import { justUpdated, reloadIfOld } from './fresh.ts';
import { AIM_KEY } from './platform.ts';
import { Net } from './net.ts';
import { Game } from './game.ts';
import { Timers } from './timers.ts';
import type { BotLevel, Mode, ServerMsg } from '../shared/protocol.ts';
import type { PropState } from '../shared/protocol.ts';
import { yawQuat } from '../shared/math.ts';
const canvas = document.getElementById('game') as HTMLCanvasElement;
let net: Net | null = null,
  game: Game | null = null,
  menuT = 0,
  lightUp = () => undefined as void;
/** Resolves once every shader is ready. The menu works before that; a match waits for it. */
const lit = new Promise<void>(ok => (lightUp = ok));
let isLit = false,
  joining = false;
const snd = createAudio();
async function join(
  how: 'create' | 'code' | 'quick' | 'practice',
  mode: Mode,
  name: string,
  code?: string,
  level?: BotLevel,
) {
  snd.unlock();
  if (net) return;
  if (how === 'practice') void ctl.lock();
  const n: Net = (net = new Net({
    msg: m => onMsg(n, m),
    snap: s => {
      if (net === n) game?.onSnap(s);
    },
    close: () => {
      if (net === n) {
        quit();
        ui.error('Lost connection to the server.');
      }
    },
  }));
  try {
    await n.ready;
    // Asked on every join, once connected: the server cannot change any more without closing this connection.
    if ((await reloadIfOld()) || net !== n) return;
    if (!isLit) {
      joining = true;
      await lit;
      joining = false;
      if (net !== n) return;
    }
    n.send({ t: 'join', name, mode, how, code, level });
  } catch (e) {
    if (net === n) {
      quit();
      ui.error((e as Error).message);
    }
  }
}
function quit() {
  const n = net;
  net = null;
  n?.send({ t: 'leave' });
  n?.close();
  game?.dispose();
  game = null;
  ctl.release();
  showcase();
  ui.menu();
}
function onMsg(n: Net, m: ServerMsg) {
  if (net !== n) return;
  if (m.t === 'welcome') {
    game?.dispose();
    game = new Game(m, { net: n, env, act, snd, ui, ctl, map });
  } else if (m.t === 'error') {
    if (m.fatal) quit();
    ui.error(m.msg);
  } else {
    const was = game?.phase;
    game?.onMsg(m);
    if (m.t === 'phase' && m.phase !== 'lobby' && was === 'lobby' && !ctl.active)
      void ctl.lock().then(() => {
        if (!ctl.active) ui.paused(true);
      });
  }
}
const ui = createUI({
  join: (h, m, n, c) => void join(h, m, n, c),
  leave: quit,
  team: t => net?.send({ t: 'team', team: t }),
  ready: r => net?.send({ t: 'ready', ready: r }),
  bots: (on, level) => net?.send({ t: 'bots', on, level }),
  start: () => net?.send({ t: 'start' }),
  resume: () => {
    snd.unlock();
    void ctl.lock();
  },
  settings: s => {
    ctl.settings = s;
    snd.volume(s.volume);
    env?.setQuality(s.quality);
    size();
  },
});
const ctl = new Controls(canvas, ui.settings);
ctl.onLock = on => {
  if (game && game.phase !== 'lobby') ui.paused(!on && game.phase !== 'matchEnd');
};
ctl.onMacCaps = () => ui.error(`Hold ${AIM_KEY} to aim.`);
canvas.addEventListener('click', () => {
  if (game && game.phase !== 'lobby' && !ctl.active) void ctl.lock();
});
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: 'high-performance',
  stencil: false,
});
const map = buildMap();
performance.mark('bs:boot');
const assets = await loadAssets(renderer, (f, l) => ui.loading(f * 0.85, l));
performance.mark('bs:assets');
ui.loading(0.88, 'Raising the barn');
await new Timers().sleep(30);
const env = await createEnvironment(renderer, assets, map, ui.settings.quality, f =>
  ui.loading(0.88 + f * 0.1, 'Raising the barn'),
);
performance.mark('bs:env');
const act = await createActors(env, assets, map);
performance.mark('bs:actors');
snd.volume(ui.settings.volume);
function size() {
  env?.resize(innerWidth, innerHeight, Math.min(devicePixelRatio, 2));
}
function showcase() {
  act.syncProps(map.props.map((p, i): PropState => ({ id: i, kind: p.kind, p: p.p, q: yawQuat(p.yaw), holder: -1 })));
  act.showView(false);
  env.camera.fov = 48;
  env.camera.updateProjectionMatrix();
}
addEventListener('resize', size);
size();
showcase();
performance.mark('bs:menu');
canvas.style.opacity = '0';
ui.loaded();
ui.menu();
if (justUpdated()) ui.error('Toofan was updated just now. This is the new version.');
await env.warm(f => {
  if (joining && net) ui.loading(f, 'Lighting the lanterns');
});
isLit = true;
lightUp();
performance.mark('bs:ready');
canvas.style.transition = 'opacity 0.9s';
canvas.style.opacity = '1';
let last = performance.now(),
  fps = 60,
  statT = 0;
function loop(now: number) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (dt <= 0) return;
  fps += (1 / dt - fps) * 0.05;
  if (game && game.phase !== 'lobby') game.frame(dt);
  else {
    menuT += dt;
    const a = 3.1 + Math.sin(menuT * 0.04) * 0.25, // stays clear of the shed and the zip line
      c = env.camera;
    c.position.set(Math.sin(a) * 22 + 2, 3.2 + Math.sin(menuT * 0.11) * 0.5, Math.cos(a) * -22 + 2);
    c.lookAt(-9, 3.2, -2); // left of centre, so the menu does not cover the barn
    act.update(dt, c);
    env.render(dt, { hurt: 0, flash: 0, ads: 0 });
  }
  if (ui.settings.showStats && (statT += dt) > 0.25) {
    statT = 0;
    ui.stats({ fps, ping: net?.ping ?? 0, loss: net?.lossPct ?? 0, transport: net?.transport ?? '-', ...env.stats() });
  }
}
requestAnimationFrame(loop);
// Test hook, used for automated playtests in development builds only.
if (import.meta.env.DEV) {
  const { Driver } = await import('./dev/drive.ts');
  const bs = {
    get game() {
      return game;
    },
    get net() {
      return net;
    },
    env,
    act,
    ctl,
    ui,
    map,
    renderer,
    join,
    leave: quit,
  };
  Object.assign(window, { __bs: Object.assign(bs, { drive: new Driver(bs) }) });
}
