/** Unreliable, unordered datagrams to browsers over a WebRTC data channel. All peers share one UDP port. */
import ndc, { type DataChannel, type PeerConnection } from 'node-datachannel';
import type { ServerMsg } from '../shared/protocol.ts';

const PORT = Number(process.env.RTC_PORT ?? 7777);
const PUBLIC_IP = process.env.PUBLIC_IP ?? '';
const MAX_BUFFERED = 12_000; // bytes queued before stale snapshots are dropped
const MAX_CANDIDATES = 40;
ndc.initLogger('Error', (_level, m) => {
  if (!/sctp|closed|DTLS alert/i.test(m)) console.warn('[rtc]', m);
});

/** EC2 only sees its private address, but maps ports 1:1, so a host candidate stays valid with the public IP swapped in.
 *  Format: candidate:<foundation> <component> <proto> <priority> <ip> <port> typ host */
export function publicCandidate(candidate: string, ip: string): string | null {
  const f = candidate.split(' ');
  if (f[7] !== 'host' || !/^\d+(\.\d+){3}$/.test(f[4]) || f[4].startsWith('127.')) return null;
  f[0] += '9';
  f[4] = ip;
  return f.join(' ');
}

export class RtcPeer {
  open = false;
  private pc: PeerConnection;
  private dc: DataChannel;
  private closed = false;
  private candidates = 0;
  constructor(name: string, signal: (m: ServerMsg) => void, onData: (b: Uint8Array) => void) {
    this.pc = new ndc.PeerConnection(name, {
      iceServers: [],
      enableIceUdpMux: true,
      portRangeBegin: PORT,
      portRangeEnd: PORT,
    });
    this.pc.onLocalDescription((sdp, type) => {
      if (type === 'offer') signal({ t: 'rtc', kind: 'offer', data: sdp });
    });
    this.pc.onLocalCandidate((c, mid) => {
      signal({ t: 'rtc', kind: 'candidate', data: c, mid });
      const pub = PUBLIC_IP ? publicCandidate(c, PUBLIC_IP) : null;
      if (pub) signal({ t: 'rtc', kind: 'candidate', data: pub, mid });
    });
    this.pc.onStateChange(s => {
      if (s === 'closed' || s === 'failed' || s === 'disconnected') this.open = false;
      else if (s === 'connected' && this.dc.isOpen()) this.open = true;
    });
    this.dc = this.pc.createDataChannel('game', { unordered: true, maxRetransmits: 0 });
    this.dc.onOpen(() => (this.open = true));
    this.dc.onClosed(() => (this.open = false));
    this.dc.onError(() => (this.open = false));
    this.dc.onMessage(m => {
      if (typeof m !== 'string') onData(new Uint8Array(m));
    });
  }
  signal(kind: 'answer' | 'candidate', data: string, mid = '0') {
    if (this.closed) return;
    try {
      if (kind === 'answer') {
        if (!this.pc.remoteDescription()) this.pc.setRemoteDescription(data, 'answer');
      } else if (++this.candidates <= MAX_CANDIDATES) this.pc.addRemoteCandidate(data, mid);
    } catch {
      // Malformed signalling only costs that client its UDP channel: it stays on WebSocket.
    }
  }
  /** False when the caller must fall back. A full buffer counts as sent, because late state is worthless. */
  send(b: Uint8Array): boolean {
    if (!this.open || this.closed) return false;
    try {
      if (this.dc.bufferedAmount() <= MAX_BUFFERED) this.dc.sendMessageBinary(b);
      return true;
    } catch {
      this.open = false;
      return false;
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.dc.close();
    this.pc.close();
  }
}
export const rtcCleanup = () => ndc.cleanup();
