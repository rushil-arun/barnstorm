/** The only place untrusted text becomes typed messages. */
import { BOT_LEVELS, type ClientMsg, type Mode, type ServerMsg } from './protocol.ts';
type Raw = Record<string, unknown>;
/** Parses a JSON object, or returns an empty one. */
export function parseRecord(raw: string): Raw {
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : {};
  } catch {
    return {};
  }
}
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const cleanName = (s: string): string =>
  s
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, 16) || 'Player';
const botLevel = (x: unknown) => BOT_LEVELS.find(l => l === x) ?? null;
/** Returns null for anything that is not exactly a valid client message. Never throws. */
export function parseClientMsg(raw: string): ClientMsg | null {
  const m = parseRecord(raw);
  switch (m.t) {
    case 'join': {
      const name = text(m.name, 64),
        how = m.how,
        mode = m.mode;
      if (name === null || (mode !== 1 && mode !== 2 && mode !== 3)) return null;
      if (how !== 'create' && how !== 'code' && how !== 'quick' && how !== 'practice') return null;
      const code = text(m.code, 8)?.trim().toUpperCase();
      if (how === 'code' && !(code && /^[A-Z]{4}$/.test(code))) return null;
      const level = botLevel(m.level);
      return {
        t: 'join',
        name: cleanName(name),
        mode: mode satisfies Mode,
        how,
        ...(code ? { code } : {}),
        ...(level ? { level } : {}),
      };
    }
    case 'rtc': {
      const data = text(m.data, 16384),
        mid = text(m.mid, 32) ?? undefined;
      if (data === null || (m.kind !== 'answer' && m.kind !== 'candidate')) return null;
      return { t: 'rtc', kind: m.kind, data, ...(mid === undefined ? {} : { mid }) };
    }
    case 'team':
      return m.team === 0 || m.team === 1 ? { t: 'team', team: m.team } : null;
    case 'ready':
      return typeof m.ready === 'boolean' ? { t: 'ready', ready: m.ready } : null;
    case 'bots': {
      const level = botLevel(m.level);
      return typeof m.on === 'boolean' && level ? { t: 'bots', on: m.on, level } : null;
    }
    case 'ping': {
      const c = finite(m.c),
        rtt = finite(m.rtt);
      return c === null || rtt === null ? null : { t: 'ping', c, rtt: Math.max(0, Math.min(9999, rtt)) };
    }
    case 'start':
      return { t: 'start' };
    case 'leave':
      return { t: 'leave' };
    default:
      return null;
  }
}
/** The server is trusted, so this only restores the type. */
export const parseServerMsg = (raw: string): ServerMsg => JSON.parse(raw) as ServerMsg;
