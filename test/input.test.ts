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
  it('aim only while held', async () => {
    for (const [platform, key] of [
      ['MacIntel', 'AltLeft'],
      ['Win32', 'AltLeft'],
      ['Win32', 'CapsLock'],
    ]) {
      const { ctl, down, up } = await controls(platform);
      down(key);
      ctl.sample();
      expect(ctl.sample() & B.ADS, `${key} held`).toBe(B.ADS);
      up(key);
      expect(ctl.sample() & B.ADS, `${key} let go`).toBe(0);
    }
  });
  it('Caps Lock never leaves the scope open on a Mac, where letting go sends nothing', async () => {
    const { ctl, down } = await controls('MacIntel'),
      told = vi.fn();
    ctl.onMacCaps = told;
    down('CapsLock');
    expect(ctl.sample() & B.ADS).toBe(0);
    expect(told).toHaveBeenCalledOnce();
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
