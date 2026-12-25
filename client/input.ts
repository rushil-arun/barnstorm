/** Keyboard + mouse. Mouse deltas are applied to the view immediately, never waiting for a tick. */
import { B } from '../shared/movement.ts';
import { clamp } from '../shared/math.ts';
import type { Settings } from './api.ts';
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
  private held = new Set<string>();
  private mouse = 0;
  private tapped = 0;
  private el: HTMLElement;
  private lastWheel = 0;
  constructor(el: HTMLElement, s: Settings) {
    this.el = el;
    this.settings = s;
    addEventListener('keydown', e => {
      if (!this.locked) return;
      if (e.code === 'Tab') this.tab = true;
      if (/^Digit[1-5]$/.test(e.code)) this.slot = +e.code[5] - 1;
      if (KEYS[e.code] || e.code === 'Tab') e.preventDefault();
      if (!e.repeat && KEYS[e.code]) {
        this.held.add(e.code);
        this.tapped |= KEYS[e.code];
      }
    });
    addEventListener('keyup', e => {
      this.held.delete(e.code);
      if (e.code === 'Tab') this.tab = false;
    });
    addEventListener('mousedown', e => {
      if (!this.locked) return;
      const b = e.button === 0 ? B.FIRE : e.button === 2 ? B.ADS : 0;
      this.mouse |= b;
      this.tapped |= b;
    });
    addEventListener('mouseup', e => {
      this.mouse &= ~(e.button === 0 ? B.FIRE : e.button === 2 ? B.ADS : 0);
    });
    addEventListener('contextmenu', e => {
      if (e.target === el || this.locked) e.preventDefault();
    });
    addEventListener(
      'wheel',
      e => {
        if (!this.locked) return;
        const t = performance.now();
        if (t - this.lastWheel < 90 || Math.abs(e.deltaY) < 3) return;
        this.lastWheel = t;
        this.slot = (this.slot + (e.deltaY > 0 ? 1 : 4)) % 5;
      },
      { passive: true },
    );
    addEventListener('blur', () => this.clear());
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.clear();
      this.onLock(this.locked);
    });
    document.addEventListener('mousemove', e => {
      if (!this.locked || Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return; // Chrome sometimes reports a bogus jump on lock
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
  get locked() {
    return document.pointerLockElement === this.el;
  }
  async lock() {
    try {
      await (this.el as unknown as { requestPointerLock(o?: object): Promise<void> }).requestPointerLock({
        unadjustedMovement: true,
      });
    } catch {
      try {
        await this.el.requestPointerLock();
      } catch {
        /* needs a fresh click */
      }
    }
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
    for (const k of this.held) b |= KEYS[k];
    this.tapped = 0;
    return b;
  }
}
