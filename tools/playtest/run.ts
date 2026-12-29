/**
 * Plays the real game in a browser without a screen, graphics card or person, and fails if a feature is broken.
 * Usage: node tools/playtest/run.ts [--out dir] [--only text] [--list]
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type Browser, type Page, chromium } from 'playwright-core';
import { type Play, SCENARIOS, type Scenario } from './scenarios.ts';

const repo = path.resolve(import.meta.dirname, '../..');
const option = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const only = option('--only')?.toLowerCase() ?? '',
  out = path.resolve(option('--out') ?? path.join(tmpdir(), 'toofan-playtest'));
declare global {
  interface Window {
    __link: string[];
  }
}
const SOLDIER = 'https://raw.githubusercontent.com/mrdoob/three.js/r180/examples/models/gltf/Soldier.glb';
/** Software drawing. Only pictures are drawn, so the match itself still runs at full speed. */
const FLAGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio'];
const CLOUD_CHROME = '/opt/pw-browsers/chromium';

/** The character is licensed, so a fresh clone lacks it. Without it players are invisible and pictures prove little. */
async function character() {
  if (existsSync(path.join(repo, 'public/assets/model/soldier.glb'))) return;
  const raw = path.join(repo, 'assets-src/model/Soldier.glb');
  if (!existsSync(raw)) {
    let r = await fetch(SOLDIER);
    // GitHub answers 429 or 5xx now and then, which once kept a good build of main from going live.
    for (let wait = 2; !r.ok && (r.status === 429 || r.status >= 500) && wait <= 32; wait *= 2) {
      await sleep(wait * 1000);
      r = await fetch(SOLDIER);
    }
    if (!r.ok) throw new Error(`could not download the character: HTTP ${r.status}`);
    mkdirSync(path.dirname(raw), { recursive: true });
    writeFileSync(raw, Buffer.from(await r.arrayBuffer()));
  }
  execFileSync('npm', ['run', '--silent', 'assets', 'soldier'], { cwd: repo, stdio: 'inherit' });
}
const freePort = () =>
  new Promise<number>((ok, fail) => {
    const s = createServer().on('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      s.close(() => (a && typeof a === 'object' ? ok(a.port) : fail(new Error('no port'))));
    });
  });
/** For the game's UDP link. Below 32768, because Linux hands higher ports to any program that asks, the browser included. */
async function freeUdpPort(): Promise<number> {
  for (let port = 20_000 + (process.pid % 10_000), left = 50; left > 0; port++, left--) {
    const free = await new Promise<boolean>(ok => {
      const s = createSocket('udp4').on('error', () => ok(false));
      s.bind(port, () => s.close(() => ok(true)));
    });
    if (free) return port;
  }
  throw new Error('no free UDP port');
}
async function serve(port: number): Promise<ChildProcess> {
  const file = path.join(out, 'server.log'),
    log = openSync(file, 'w');
  const p = spawn(path.join(repo, 'tools/play.sh'), [path.join(out, 'build'), String(port)], {
    stdio: ['ignore', log, log],
    env: { ...process.env, RTC_PORT: String(await freeUdpPort()) },
  });
  for (let i = 0; i < 240; i++) {
    if (p.exitCode !== null) break;
    const ok = await fetch(`http://127.0.0.1:${port}/healthz`).then(
      r => r.ok,
      () => false,
    );
    if (ok) return p;
    await sleep(250);
  }
  p.kill();
  throw new Error(`the server did not start:\n${readFileSync(file, 'utf8').slice(-2000)}`);
}
interface Result {
  name: string;
  failed: string[];
  lines: string[];
}
async function picture(page: Page, file: string) {
  await page.evaluate(() => window.__bs.drive.frame());
  await page.screenshot({ path: file, timeout: 120_000 });
}
/** Notes every step of setting up the UDP link, because a failed link leaves no other trace. */
function traceLink() {
  const notes: string[] = [];
  const note = (...a: unknown[]) => void notes.push([Math.round(performance.now()), ...a].join(' '));
  window.__link = notes;
  const Socket = window.WebSocket,
    Peer = window.RTCPeerConnection;
  let sockets = 0,
    peers = 0;
  window.WebSocket = class extends Socket {
    private n = ++sockets;
    constructor(url: string | URL) {
      super(url);
      this.addEventListener('close', () => note('socket', this.n, 'closed'));
      this.addEventListener('message', (e: MessageEvent<unknown>) => {
        if (typeof e.data === 'string' && e.data.startsWith('{"t":"rtc"'))
          note('socket', this.n, 'got', e.data.slice(11, 130));
      });
    }
    override send(data: string | ArrayBufferView<ArrayBuffer>) {
      if (typeof data === 'string' && /^{"t":"(rtc|join)"/.test(data))
        note('socket', this.n, 'sent', data.slice(5, 130));
      super.send(data);
    }
  };
  window.RTCPeerConnection = class extends Peer {
    constructor(config?: RTCConfiguration) {
      super(config);
      const n = ++peers;
      note('peer', n, 'made');
      this.addEventListener('signalingstatechange', () => note('peer', n, 'signaling', this.signalingState));
      this.addEventListener('icegatheringstatechange', () => note('peer', n, 'gathering', this.iceGatheringState));
      this.addEventListener('iceconnectionstatechange', () => note('peer', n, 'ice', this.iceConnectionState));
      this.addEventListener('connectionstatechange', () => note('peer', n, 'link', this.connectionState));
      this.addEventListener('datachannel', () => note('peer', n, 'channel'));
    }
  };
}
async function open(browser: Browser, url: string, problems: string[]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.on('pageerror', e => problems.push(`uncaught: ${e.message}`));
  page.on('console', m => {
    if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 300)}`);
  });
  await page.addInitScript(traceLink);
  await page.goto(url);
  await page.waitForFunction(() => '__bs' in window, null, { timeout: 90_000 });
  await page.evaluate(() => window.__bs.drive.drawOnDemand());
  // The first picture of a match builds the last shaders, which can take most of a minute. Do that before any clock counts.
  await page.evaluate(() => window.__bs.drive.sandbox());
  await picture(page, path.join(out, 'warm-up.png'));
  await page.evaluate(() => window.__bs.drive.leave());
  return page;
}
async function playOne(page: Page, s: Scenario, problems: string[]): Promise<Result> {
  const failed: string[] = [],
    lines: string[] = [],
    slug = s.name.replace(/\W+/g, '-');
  problems.length = 0;
  const t: Play = {
    run: (fn, arg) => page.evaluate(fn as never, arg as never),
    check(what, ok, detail) {
      const line = `${what}: ${JSON.stringify(detail, (_, v: unknown) => (typeof v === 'number' ? +v.toFixed(2) : v))}`;
      lines.push(`${ok ? '✓' : '✖'} ${line}`);
      if (!ok) failed.push(line);
    },
    async shot(name) {
      const file = path.join(out, `${slug}--${name}.png`);
      await picture(page, file);
      const { draws, tris } = await page.evaluate(() => window.__bs.env.stats());
      lines.push(`  ${path.basename(file)} (${draws} draw calls, ${Math.round(tris / 1000)}k triangles)`);
    },
    key: (code, ms) => page.keyboard.press(code, { delay: ms }),
  };
  try {
    await page.evaluate(async mode => {
      const { drive } = window.__bs;
      if (mode === 'sandbox') await drive.sandbox();
      else await drive.practice(mode);
    }, s.mode);
    await s.play(t);
    const n = await page.evaluate(() => window.__bs.game?.corrections ?? -1);
    t.check(`at most ${s.corrections} rejected predictions`, n >= 0 && n <= s.corrections, n);
  } catch (e) {
    t.check('runs to the end', false, (e as Error).message.split('\n')[0]);
    await t.shot('failure').catch(() => lines.push('  no picture of the failure'));
  }
  t.check('no errors in the browser', problems.length === 0, problems.slice(0, 5));
  await page.evaluate(() => window.__bs.drive.leave());
  return { name: s.name, failed, lines };
}

const chosen = SCENARIOS.filter(s => s.name.includes(only));
if (process.argv.includes('--list') || !chosen.length) {
  console.log(SCENARIOS.map(s => s.name).join('\n'));
  process.exit(chosen.length ? 0 : 1);
}
mkdirSync(out, { recursive: true });
await character();
const port = await freePort(),
  server = await serve(port);
const browser = await chromium.launch({
  args: FLAGS,
  ...(existsSync(CLOUD_CHROME) ? { executablePath: CLOUD_CHROME } : { channel: 'chrome' }),
});
const results: Result[] = [];
try {
  // One page, one scenario at a time: a second page loading or drawing takes the processor away for seconds, and then
  // walking and key presses fail for no fault of the game. Seen on GitHub's machines.
  const problems: string[] = [],
    page = await open(browser, `http://127.0.0.1:${port}/`, problems);
  // TEMPORARY, not for main: repeats the join to catch the UDP failure that only GitHub's machines show.
  for (let i = 0; i < 8; i++) {
    const again = await open(browser, `http://127.0.0.1:${port}/`, []);
    const link = await again.evaluate(async () => {
      const { drive } = window.__bs;
      await drive.sandbox();
      const { net } = window.__bs;
      for (let k = 0; k < 100 && net?.transport !== 'UDP'; k++) await drive.wait(100);
      return { via: net?.transport, now: Math.round(performance.now()), steps: window.__link };
    });
    console.log(`TRACE ${i} ${link.via} ${link.now}\n${link.steps.map(x => `   ${x}`).join('\n')}`);
    await again.close();
  }
  for (const s of chosen) {
    const r = await playOne(page, s, problems);
    results.push(r);
    console.log(`${r.failed.length ? '✖' : '✓'} ${r.name}\n${r.lines.map(l => `    ${l}`).join('\n')}`);
  }
} finally {
  await browser.close();
  server.kill();
}
const bad = results.filter(r => r.failed.length);
console.log(`\n${results.length - bad.length} of ${results.length} scenarios passed. Pictures: ${out}`);
if (bad.length) {
  console.log(`Failed: ${bad.map(r => r.name).join(', ')}`);
  console.log(`The game server said:\n${readFileSync(path.join(out, 'server.log'), 'utf8').slice(-3000)}`);
}
process.exitCode = bad.length ? 1 : 0;
