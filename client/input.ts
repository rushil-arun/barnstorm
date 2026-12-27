/** Keyboard + mouse. Mouse deltas are applied to the view immediately, never waiting for a tick. */
import { B } from '../shared/movement.ts';
import { clamp } from '../shared/math.ts';
import type { Settings } from './api.ts';
import { Timers } from './timers.ts';
const KEYS: Record<string, number> = {
  KeyW: B.FWD,
  ArrowUp: B.FWD,
  KeyS: B.BACK,
  ArrowDown: B.BACK,
  KeyA: B.LEFT,
  ArrowLeft: B.LEFT,
  KeyD: B.RIGHT,
  ArrowRight: B.RIGHT,
  Space: B.JUMP,
  KeyC: B.CROUCH,
  ControlLeft: B.CROUCH,
  ShiftLeft: B.SPRINT,
  ShiftRight: B.SPRINT,
  KeyR: B.RELOAD,
  KeyE: B.USE,
  KeyF: B.PLACE,
  KeyV: B.KICK,
  KeyQ: B.DROP,
};
type Pointer = 'mouse' | 'trackpad';
/** Browsers don't say whether a mouse is plugged in, so these two tell from what only one of the devices can do. */
export function pointerFromButtons(e: Pick<MouseEvent, 'button' | 'buttons'>): Pointer | null {
  // A trackpad has no middle or side buttons, and cannot hold left and right together.
  return e.button === 1 || e.button > 2 || (e.buttons & 3) === 3 ? 'mouse' : null;
}
export function pointerFromWheel(e: { deltaY: number; wheelDeltaY?: number }): Pointer | null {
  const raw = Math.abs(e.wheelDeltaY ?? 0);
  if (!raw) return null;
  // A wheel turns in whole notches of 120. Trackpads report any amount, always 3 per pixel in Chrome,
  // so a trackpad swipe that happens to land on 120 is told apart by that ratio.
  if (raw % 120) return 'trackpad';
  return Math.abs(raw - 3 * Math.abs(e.deltaY)) > 1 ? 'mouse' : null;
}
/** What a key does. Without a mouse Q also scopes: carrying something rules out aiming, so it never does both. */
export const keyButtons = (code: string, hasMouse: boolean) =>
  (KEYS[code] ?? 0) | (code === 'KeyQ' && !hasMouse ? B.SCOPE : 0);
export class Controls {
  yaw = 0;
  pitch = 0;
  slot = 0;
  tab = false;
  adsAmt = 0;
  zoom = 1;
  dx = 0;
  dy = 0;
  settings: Settings;
  onLock: (on: boolean) => void = () => {};
  /** Latest evidence wins, so plugging a mouse in or out mid-match is noticed. */
  private hasMouse = false;
  private held = new Set<string>();
  private mouse = 0;
  private tapped = 0;
  private el: HTMLElement;
  private lastWheel = 0;
  private free = false;
  private wanted = false;
  private timers = new Timers();
  constructor(el: HTMLElement, s: Settings) {
    this.el = el;
    this.settings = s;
    addEventListener('keydown', e => {
      if (!this.active) return;
      if (e.code === 'Escape' && this.free) return this.release(); // with a real lock, the browser handles Esc
      if (e.code === 'Tab') this.tab = true;
      if (/^Digit[1-5]$/.test(e.code)) this.slot = +e.code[5] - 1;
      if (KEYS[e.code] || e.code === 'Tab') e.preventDefault();
      if (!e.repeat && KEYS[e.code]) {
        this.held.add(e.code);
        this.tapped |= keyButtons(e.code, this.hasMouse);
      }
    });
    addEventListener('keyup', e => {
      this.held.delete(e.code);
      if (e.code === 'Tab') this.tab = false;
    });
    addEventListener('mousedown', e => {
      this.notice(pointerFromButtons(e));
      if (!this.active) return;
      const b = e.button === 0 ? B.FIRE : e.button === 2 ? B.ADS : 0;
      this.mouse |= b;
      this.tapped |= b;
    });
    addEventListener('mouseup', e => {
      this.mouse &= ~(e.button === 0 ? B.FIRE : e.button === 2 ? B.ADS : 0);
    });
    addEventListener('contextmenu', e => {
      if (e.target === el || this.active) e.preventDefault();
    });
    addEventListener(
      'wheel',
      e => {
        this.notice(pointerFromWheel(e));
        if (!this.active) return;
        const t = performance.now();
        if (t - this.lastWheel < 90 || Math.abs(e.deltaY) < 3) return;
        this.lastWheel = t;
        this.slot = (this.slot + (e.deltaY > 0 ? 1 : 4)) % 5;
      },
      { passive: true },
    );
    addEventListener('blur', () => this.clear());
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === el;
      if (locked) {
        this.free = false;
        el.style.cursor = '';
      }
      if (!this.active) this.clear();
      this.onLock(this.active);
    });
    document.addEventListener('mousemove', e => {
      if (!this.active || Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return; // Chrome sometimes reports a bogus jump on lock
      this.look(e.movementX, e.movementY);
    });
  }
  private notice(p: Pointer | null) {
    if (p) this.hasMouse = p === 'mouse';
  }
  look(mx: number, my: number) {
    const s = this.settings,
      k = 0.0021 * s.sens * (1 + (s.adsSens / this.zoom - 1) * this.adsAmt);
    this.yaw -= mx * k;
    this.pitch = clamp(this.pitch - my * k * (s.invertY ? -1 : 1), -1.54, 1.54);
    this.dx += mx * k;
    this.dy += my * k;
  }
  /** True while the player is steering: the pointer is locked, or the browser refused and we follow the free cursor. */
  get active() {
    return this.free || document.pointerLockElement === this.el;
  }
  /** Starts steering. Stays inactive only when the browser wants a fresh click first. */
  async lock() {
    if (this.active) return;
    this.wanted = true;
    let err = await this.request();
    // Chrome refuses for about a second after Esc.
    if (err === 'SecurityError') {
      await this.timers.sleep(1300);
      if (!this.wanted) return;
      err = await this.request();
    }
    if (err && err !== 'NotAllowedError' && this.wanted && !this.active) this.setFree(true);
  }
  /** Stops steering, however it was started. */
  release() {
    this.wanted = false;
    if (this.free) this.setFree(false);
    document.exitPointerLock();
  }
  private async request(): Promise<string | null> {
    const el = this.el as unknown as { requestPointerLock(o?: object): Promise<void> };
    let err: string | null = null;
    // Raw mouse input is not available on every system, so fall back to normal input.
    for (const options of [{ unadjustedMovement: true }, undefined]) {
      try {
        await el.requestPointerLock(options);
        return null;
      } catch (e) {
        err = e instanceof DOMException ? e.name : 'Error';
      }
    }
    return err;
  }
  private setFree(on: boolean) {
    this.free = on;
    this.el.style.cursor = on ? 'none' : '';
    if (!on) this.clear();
    this.onLock(on);
  }
  clear() {
    this.held.clear();
    this.mouse = 0;
    this.tapped = 0;
    this.tab = false;
  }
  /** Buttons for one tick. A tap shorter than a tick still registers. */
  sample() {
    let b = this.mouse | this.tapped;
    for (const k of this.held) b |= keyButtons(k, this.hasMouse);
    this.tapped = 0;
    return b;
  }
}
