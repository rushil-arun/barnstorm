/** Which keys work while held and which stay on, tested with the events a browser sends. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../client/api.ts';
import type { Controls } from '../client/input.ts';
import { B } from '../shared/movement.ts';

/** Controls that are steering, on the given computer. */
async function controls(platform: string) {
  vi.resetModules();
  const page = Object.assign(new EventTarget(), { pointerLockElement: null as unknown }),
    window = new EventTarget(),
    canvas = {};
  page.pointerLockElement = canvas;
  vi.stubGlobal('navigator', { platform });
  vi.stubGlobal('document', page);
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
  const { Controls: Made } = await import('../client/input.ts');
  const ctl: Controls = new Made(canvas as HTMLElement, {} as Settings);
  const send = (type: string, code: string) =>
    window.dispatchEvent(Object.assign(new Event(type), { code, repeat: false }));
  return { ctl, down: (c: string) => send('keydown', c), up: (c: string) => send('keyup', c) };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe('keys', () => {
  it('work only while held', async () => {
    for (const [platform, key, button] of [
      ['MacIntel', 'ShiftLeft', B.ADS],
      ['MacIntel', 'ShiftRight', B.ADS],
      ['Win32', 'ShiftLeft', B.ADS],
      ['Win32', 'CapsLock', B.SPRINT],
    ] as const) {
      const { ctl, down, up } = await controls(platform);
      down(key);
      ctl.sample();
      expect(ctl.sample(), `${key} held`).toBe(button);
      up(key);
      expect(ctl.sample(), `${key} let go`).toBe(0);
    }
  });
  it('Caps Lock on a Mac sprints until it is pressed again, whether or not its light was on', async () => {
    for (const lit of [false, true]) {
      const { ctl, down, up } = await controls('MacIntel');
      // One event per press: the light going on is `keydown`, going off is `keyup`.
      const [first, second] = lit ? [up, down] : [down, up];
      first('CapsLock');
      ctl.sample();
      expect(ctl.sample(), 'first press').toBe(B.SPRINT);
      second('CapsLock');
      expect(ctl.sample(), 'second press').toBe(0);
    }
  });
  it('Q crouches until it is pressed again', async () => {
    const { ctl, down, up } = await controls('MacIntel');
    down('KeyQ');
    up('KeyQ');
    expect(ctl.sample() & B.CROUCH).toBe(B.CROUCH);
    down('KeyQ');
    expect(ctl.sample() & B.CROUCH).toBe(0);
  });
});
