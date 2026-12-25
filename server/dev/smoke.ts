/** Joins a practice match over a real socket and measures the link. Usage: tsx server/dev/smoke.ts [udp|tcp] [seconds] [ws url] */
import ndc, { type DataChannel } from 'node-datachannel';
import { WebSocket } from 'ws';
import { parseServerMsg } from '../../shared/parse.ts';
import { B, type Input } from '../../shared/movement.ts';
import { type ClientMsg, decodeSnapshot, encodeInputs } from '../../shared/protocol.ts';

const [mode = 'udp', seconds = '15', url = 'ws://127.0.0.1:8080/ws'] = process.argv.slice(2);
const ws = new WebSocket(url);
const pc = new ndc.PeerConnection('smoke', { iceServers: [] });
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
const early: [string, string][] = [];
const got = { udp: 0, tcp: 0, bytes: 0, json: 0 };
const rtt: number[] = [],
  gaps: number[] = [],
  inputLag: number[] = [],
  sentAt = new Map<number, number>();
let dc: DataChannel | null = null,
  tick = 0,
  lastAt = 0,
  first = 0,
  lastAck = 0,
  described = false;

pc.onLocalDescription((sdp, type) => {
  if (type === 'answer') send({ t: 'rtc', kind: 'answer', data: sdp });
});
pc.onLocalCandidate((c, mid) => send({ t: 'rtc', kind: 'candidate', data: c, mid }));
pc.onDataChannel(d => {
  dc = d;
  d.onMessage(m => {
    if (typeof m !== 'string') snapshot(new Uint8Array(m), 'udp');
  });
});
function snapshot(b: Uint8Array, via: 'udp' | 'tcp') {
  const s = decodeSnapshot(b),
    now = performance.now();
  got[via]++;
  got.bytes += b.length;
  first ||= s.tick;
  if (lastAt) gaps.push(now - lastAt);
  lastAt = now;
  tick = Math.max(tick, s.tick);
  if (s.ack > lastAck) {
    lastAck = s.ack;
    const at = sentAt.get(s.ack);
    if (at !== undefined) inputLag.push(now - at);
  }
}
ws.on('message', (data: Buffer, binary: boolean) => {
  if (binary) return snapshot(data, 'tcp');
  got.json += data.length;
  const m = parseServerMsg(data.toString());
  if (m.t === 'pong') rtt.push(performance.now() - m.c);
  else if (m.t === 'error') console.error('server said:', m.msg);
  else if (m.t === 'rtc' && mode === 'udp') {
    if (m.kind === 'offer') {
      pc.setRemoteDescription(m.data, 'offer');
      described = true;
      for (const [c, mid] of early) pc.addRemoteCandidate(c, mid);
    } else if (described) pc.addRemoteCandidate(m.data, m.mid ?? '0');
    else early.push([m.data, m.mid ?? '0']);
  }
});
ws.on('open', () => {
  send({ t: 'join', name: 'Smoke', mode: 3, how: 'practice' });
  const recent: Input[] = [];
  let seq = 0;
  const started = performance.now();
  const timer = setInterval(() => {
    while (seq < ((performance.now() - started) / 1000) * 60) {
      recent.push({ seq: ++seq, buttons: B.FWD, yaw: seq / 90, pitch: 0, slot: 0 });
      if (recent.length > 4) recent.shift();
      sentAt.set(seq, performance.now());
      const b = encodeInputs(tick, recent);
      if (dc?.isOpen()) dc.sendMessageBinary(b);
      else ws.send(b);
    }
    if (seq % 30 < 2) send({ t: 'ping', c: performance.now(), rtt: 0 });
  }, 4);
  setTimeout(
    () => {
      clearInterval(timer);
      const q = (a: number[], f: number) => +([...a].sort((x, y) => x - y)[Math.floor(a.length * f)] ?? NaN).toFixed(2);
      const n = got.udp + got.tcp,
        s = Number(seconds);
      console.log(mode, {
        snapshots: { udp: got.udp, tcp: got.tcp, perSec: +(n / s).toFixed(1), lost: tick - first + 1 - n },
        gapMs: { p50: q(gaps, 0.5), p99: q(gaps, 0.99) },
        rttMs: { p50: q(rtt, 0.5), p99: q(rtt, 0.99) },
        inputToAckMs: { p50: q(inputLag, 0.5), p99: q(inputLag, 0.99) },
        downKBs: { snapshots: +(got.bytes / 1024 / s).toFixed(1), events: +(got.json / 1024 / s).toFixed(1) },
      });
      ws.close();
      pc.close();
      ndc.cleanup();
      process.exit(n > 0 && (mode !== 'udp' || got.udp > 0) ? 0 : 1);
    },
    Number(seconds) * 1000,
  );
});
