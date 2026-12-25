/** Connection: WebSocket for reliable JSON, WebRTC data channel (UDP) for inputs and snapshots, WS binary as the fallback. */
import { parseServerMsg } from '../shared/parse.ts';
import { Timers } from './timers.ts';
import { MSG_SNAP, decodeSnapshot, type ClientMsg, type ServerMsg, type Snapshot } from '../shared/protocol.ts';
export interface NetEvents {
  msg(m: ServerMsg): void;
  snap(s: Snapshot): void;
  close(): void;
}
export class Net {
  ws: WebSocket;
  dc: RTCDataChannel | null = null;
  pc: RTCPeerConnection | null = null;
  ping = 0;
  lossPct = 0;
  ready: Promise<void>;
  private ev: NetEvents;
  private last = 0;
  private got = 0;
  private first = 0;
  private timers = new Timers();
  private closed = false;
  private cands: RTCIceCandidateInit[] = [];
  constructor(ev: NetEvents) {
    this.ev = ev;
    const ws = (this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    ws.binaryType = 'arraybuffer';
    this.ready = new Promise((ok, no) => {
      ws.onopen = () => ok();
      ws.onerror = () => no(new Error('Could not reach the server'));
    });
    ws.onmessage = e => {
      if (typeof e.data !== 'string') return this.bin(e.data);
      const m = parseServerMsg(e.data);
      if (m.t === 'rtc') void this.rtc(m);
      else if (m.t === 'pong')
        this.ping = this.ping ? this.ping * 0.8 + (performance.now() - m.c) * 0.2 : performance.now() - m.c;
      else ev.msg(m);
    };
    ws.onclose = () => {
      const was = this.closed;
      this.close();
      if (!was) ev.close();
    };
    this.timers.every(1000, () => {
      if (ws.readyState === 1) this.send({ t: 'ping', c: performance.now(), rtt: Math.round(this.ping) });
    });
  }
  get transport() {
    return this.dc?.readyState === 'open' ? 'UDP' : 'TCP';
  }
  send(m: ClientMsg) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }
  sendInputs(b: Uint8Array) {
    if (this.dc?.readyState === 'open') {
      if (this.dc.bufferedAmount < 4096) this.dc.send(b as Uint8Array<ArrayBuffer>);
    } else if (this.ws.readyState === 1 && this.ws.bufferedAmount < 4096) this.ws.send(b as Uint8Array<ArrayBuffer>);
  }
  close() {
    this.closed = true;
    this.timers.dispose();
    this.pc?.close();
    this.pc = null;
    this.dc = null;
    if (this.ws.readyState <= 1) this.ws.close();
  }
  private bin(b: ArrayBuffer) {
    if (new Uint8Array(b)[0] !== MSG_SNAP) return;
    const s = decodeSnapshot(b);
    if (s.tick <= this.last) return; // late or duplicate: newer data already applied
    if (!this.first) this.first = s.tick;
    this.got++;
    this.last = s.tick;
    const span = s.tick - this.first + 1;
    if (span >= 120) {
      this.lossPct = Math.max(0, 100 * (1 - this.got / span));
      this.first = 0;
      this.got = 0;
    }
    this.ev.snap(s);
  }
  private async rtc(m: Extract<ServerMsg, { t: 'rtc' }>) {
    try {
      if (m.kind === 'offer') {
        this.pc?.close();
        const pc = (this.pc = new RTCPeerConnection({ iceServers: [] }));
        pc.ondatachannel = e => {
          e.channel.binaryType = 'arraybuffer';
          e.channel.onmessage = x => this.bin(x.data);
          this.dc = e.channel;
        };
        pc.onicecandidate = e => {
          if (e.candidate?.candidate)
            this.send({ t: 'rtc', kind: 'candidate', data: e.candidate.candidate, mid: e.candidate.sdpMid ?? '0' });
        };
        await pc.setRemoteDescription({ type: 'offer', sdp: m.data });
        await pc.setLocalDescription(await pc.createAnswer());
        this.send({ t: 'rtc', kind: 'answer', data: pc.localDescription!.sdp });
        for (const c of this.cands.splice(0)) await pc.addIceCandidate(c);
      } else {
        const c = { candidate: m.data, sdpMid: m.mid ?? '0' };
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(c);
        else this.cands.push(c);
      }
    } catch (e) {
      console.warn('WebRTC unavailable, staying on WebSocket', e);
    }
  }
}
