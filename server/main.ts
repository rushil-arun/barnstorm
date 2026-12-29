/** Entry point: HTTP, WebSocket sessions, room directory and the 60 Hz loop. */
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { type IncomingMessage, createServer } from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { TICK_RATE } from '../shared/constants.ts';
import { parseClientMsg } from '../shared/parse.ts';
import { type ClientMsg, MSG_INPUT, type ServerMsg, decodeInputs } from '../shared/protocol.ts';
import { initPhysics } from './physics.ts';
import { navGraph } from './bots.ts';
import { type Conn, Room } from './room.ts';
import { RtcPeer, rtcCleanup } from './rtc.ts';
import { serveStatic } from './static.ts';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '127.0.0.1';
const ROOT = path.resolve(process.env.STATIC_DIR ?? 'dist/client');
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 12);
const MAX_PER_IP = Number(process.env.MAX_PER_IP ?? 12);
const EMPTY_ROOM_MS = 5000;
const HEARTBEAT_MS = 8000;
/** Which build this is (commits on main), so that anyone can see what is live. 0 when it was not deployed. */
const BUILD = existsSync('BUILD') ? Number(readFileSync('BUILD', 'utf8')) : 0;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O

const rooms = new Map<string, Room>();
const perIp = new Map<string, number>();
const tickMs = new Float32Array(3600);
let ticks = 0;
await initPhysics();
navGraph();
new Room('WARM', 1, false).dispose(); // builds the shared tables before anyone joins

// ---------------------------------------------------------------- HTTP
function health() {
  const t = tickMs.slice(0, Math.min(ticks, tickMs.length)).sort();
  const q = (f: number) => +(t[Math.floor(t.length * f)] ?? 0).toFixed(2);
  return {
    ok: true,
    build: BUILD,
    rooms: rooms.size,
    players: [...rooms.values()].reduce((s, r) => s + r.humans.length, 0),
    tickMs: { p50: q(0.5), p99: q(0.99) },
    rssMB: Math.round(process.memoryUsage().rss / 1e6),
  };
}
const http = createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(health()));
    return;
  }
  serveStatic(ROOT, req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

// ---------------------------------------------------------------- rooms
function newCode(): string {
  let c: string;
  do c = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  while (rooms.has(c));
  return c;
}
function findRoom(m: Extract<ClientMsg, { t: 'join' }>): Room | string {
  if (m.how === 'code') return rooms.get(m.code ?? '') ?? `No match with code ${m.code}.`;
  if (m.how === 'quick')
    for (const r of rooms.values())
      if (r.isPublic && r.mode === m.mode && r.phase === 'lobby' && r.humans.length > 0 && !r.full) return r;
  if (rooms.size >= MAX_ROOMS) return 'The server is full right now. Try again in a few minutes.';
  const r = new Room(newCode(), m.mode, m.how === 'quick', m.how === 'practice', m.level);
  rooms.set(r.code, r);
  return r;
}
function closeRoom(r: Room) {
  rooms.delete(r.code);
  r.dispose();
}

// ---------------------------------------------------------------- sessions
/** Token bucket: `rate` per second with bursts up to `burst`. */
class Budget {
  private left: number;
  private at = performance.now();
  private rate: number;
  private burst: number;
  constructor(rate: number, burst: number) {
    this.rate = rate;
    this.burst = this.left = burst;
  }
  take(): boolean {
    const now = performance.now();
    this.left = Math.min(this.burst, this.left + ((now - this.at) / 1000) * this.rate);
    this.at = now;
    if (this.left < 1) return false;
    this.left--;
    return true;
  }
}
/** Only the reverse proxy on this machine may tell us who the real client is; it appends the address last. */
function clientIp(req: IncomingMessage): string {
  const direct = req.socket.remoteAddress ?? 'unknown';
  const forwarded = req.headers['x-forwarded-for'];
  const local = direct === '127.0.0.1' || direct === '::1' || direct === '::ffff:127.0.0.1';
  return (
    (local &&
      String(forwarded ?? '')
        .split(',')
        .at(-1)
        ?.trim()) ||
    direct
  );
}
class Session {
  alive = true;
  private room: Room | null = null;
  private id = -1;
  private peer: RtcPeer | null = null;
  private msgs = new Budget(20, 80);
  private packets = new Budget(140, 200);
  private ws: WebSocket;
  private conn: Conn = {
    send: m => this.send(m),
    sendFast: b => {
      if (this.peer?.send(b)) return;
      if (this.ws.readyState === WebSocket.OPEN && this.ws.bufferedAmount < 6000) this.ws.send(b);
    },
  };
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data: Buffer, binary: boolean) => (binary ? this.packet(data) : this.text(data.toString())));
    ws.on('pong', () => (this.alive = true));
    ws.on('error', () => ws.terminate());
  }
  send(m: ServerMsg) {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    if (this.ws.bufferedAmount > 4_000_000) this.ws.terminate();
    else this.ws.send(JSON.stringify(m));
  }
  leave() {
    this.room?.leave(this.id);
    this.room = null;
    this.peer?.close();
    this.peer = null;
  }
  private packet(b: Uint8Array) {
    if (!this.room || b.length < 10 || b.length > 400 || b[0] !== MSG_INPUT || !this.packets.take()) return;
    try {
      const d = decodeInputs(b);
      this.room.input(this.id, d.viewTick, d.inputs);
    } catch {
      // truncated packet
    }
  }
  private text(raw: string) {
    if (!this.msgs.take()) return this.ws.close(1008, 'rate limit');
    const m = parseClientMsg(raw);
    if (!m) return;
    if (m.t === 'join') this.join(m);
    else if (m.t === 'leave') this.leave();
    else if (m.t === 'rtc') this.peer?.signal(m.kind, m.data, m.mid);
    else this.room?.handle(this.id, m);
  }
  private join(m: Extract<ClientMsg, { t: 'join' }>) {
    this.leave();
    const room = findRoom(m);
    if (typeof room === 'string') return this.send({ t: 'error', msg: room, fatal: false });
    const member = room.join(m.name, this.conn);
    if (!member) return this.send({ t: 'error', msg: 'That match is full.', fatal: false });
    this.room = room;
    this.id = member.id;
    try {
      this.peer = new RtcPeer(
        `${room.code}-${member.id}`,
        x => this.send(x),
        b => this.packet(b),
      );
    } catch (e) {
      console.warn('[rtc] unavailable, using WebSocket only:', e);
    }
  }
}
const sessions = new Map<WebSocket, Session>();
const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 20_000, perMessageDeflate: false });
wss.on('connection', (ws, req) => {
  const ip = clientIp(req),
    n = (perIp.get(ip) ?? 0) + 1;
  if (n > MAX_PER_IP) return ws.close(1013, 'too many connections');
  perIp.set(ip, n);
  req.socket.setNoDelay(true);
  const session = new Session(ws);
  sessions.set(ws, session);
  ws.on('close', () => {
    session.leave();
    sessions.delete(ws);
    const left = (perIp.get(ip) ?? 1) - 1;
    if (left > 0) perIp.set(ip, left);
    else perIp.delete(ip);
  });
});
const heartbeat = setInterval(() => {
  for (const [ws, s] of sessions) {
    if (!s.alive) ws.terminate();
    else {
      s.alive = false;
      ws.ping();
    }
  }
}, HEARTBEAT_MS);

// ---------------------------------------------------------------- loop
const STEP = 1000 / TICK_RATE;
let next = performance.now() + STEP;
let stopping = false;
function tickRooms() {
  const start = performance.now();
  for (const r of rooms.values()) {
    try {
      r.tick();
    } catch (e) {
      console.error('match crashed', r.code, e);
      r.send({ t: 'error', msg: 'This match hit an error and was closed.', fatal: true });
      closeRoom(r);
      continue;
    }
    if (!r.humans.length && Date.now() - r.emptySince > EMPTY_ROOM_MS) closeRoom(r);
  }
  if (rooms.size) tickMs[ticks++ % tickMs.length] = performance.now() - start;
}
function loop() {
  if (stopping) return;
  if (performance.now() - next > 250) next = performance.now(); // after a stall, skip ahead instead of spiralling
  while (performance.now() >= next) {
    tickRooms();
    next += STEP;
  }
  // Timers fire up to ~1 ms late, so aim early and finish with short waits.
  const wait = next - performance.now();
  if (!rooms.size) setTimeout(loop, 15);
  else setTimeout(loop, wait > 2 ? Math.floor(wait - 1) : 1);
}
http.listen(PORT, HOST, () => {
  console.log(`toofan server on http://${HOST}:${PORT}`);
  loop();
});
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  for (const ws of wss.clients) ws.close(1001, 'server restarting');
  http.close();
  setTimeout(() => {
    rtcCleanup();
    process.exit(0);
  }, 400);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
