/** Keyboard + mouse. Mouse deltas are applied to the view immediately, never waiting for a tick. */
import { SLOTS } from '../shared/combat.ts';
import { B } from '../shared/movement.ts';
import { clamp } from '../shared/math.ts';
import type { Settings } from './api.ts';
import { Timers } from './timers.ts';
const MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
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
};
/** The weapon slot that a number key selects, or -1. */
const slotOf = (code: string) => (code.startsWith('Digit') && +code[5] <= SLOTS.length ? +code[5] - 1 : -1);
/** Whether this key event is a press. A Mac reports Caps Lock switching on as `keydown` and off as `keyup`, once per press. */
export const isPress = (e: Pick<KeyboardEvent, 'type' | 'code' | 'repeat'>, mac: boolean) =>
  e.code === 'CapsLock' && mac ? true : e.type === 'keydown' && !e.repeat;
/** Keys that stay on until pressed again. Holding is no option for Caps Lock: a Mac never says when it is let go. */
export class Sticky {
  crouch = false;
  aim = false;
  press(code: string) {
    if (code === 'KeyQ') this.crouch = !this.crouch;
    else if (code === 'CapsLock') this.aim = !this.aim;
    // Nobody wants the scope back after running, or on the next weapon.
    else if (code.startsWith('Shift') || slotOf(code) >= 0) this.aim = false;
  }
  clear() {
    this.crouch = this.aim = false;
  }
  get buttons() {
    return (this.crouch ? B.CROUCH : 0) | (this.aim ? B.ADS : 0);
  }
}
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
  readonly sticky = new Sticky();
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
      if (slotOf(e.code) >= 0) this.slot = slotOf(e.code);
      if (isPress(e, MAC)) this.sticky.press(e.code);
      if (KEYS[e.code] || e.code === 'Tab') e.preventDefault();
      if (!e.repeat && KEYS[e.code]) {
        this.held.add(e.code);
        this.tapped |= KEYS[e.code];
      }
    });
    addEventListener('keyup', e => {
      this.held.delete(e.code);
      if (this.active && isPress(e, MAC)) this.sticky.press(e.code);
      if (e.code === 'Tab') this.tab = false;
    });
    addEventListener('mousedown', e => {
      if (!this.active) return;
      const b = e.button === 0 ? B.FIRE : e.button === 2 ? B.ADS : 0;
      if (b === B.ADS) this.sticky.aim = false;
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
        if (!this.active) return;
        const t = performance.now();
        if (t - this.lastWheel < 90 || Math.abs(e.deltaY) < 3) return;
        this.lastWheel = t;
        this.sticky.aim = false;
        this.slot = (this.slot + (e.deltaY > 0 ? 1 : SLOTS.length - 1)) % SLOTS.length;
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
    this.sticky.clear();
    this.mouse = 0;
    this.tapped = 0;
    this.tab = false;
  }
  /** Buttons for one tick. A tap shorter than a tick still registers. */
  sample() {
    let b = this.mouse | this.tapped | this.sticky.buttons;
    for (const k of this.held) b |= KEYS[k];
    this.tapped = 0;
    return b;
  }
}
