/** Which keys stay on until they are pressed again. */
import { describe, expect, it } from 'vitest';
import { isPress, Sticky } from '../client/input.ts';
import { B } from '../shared/movement.ts';

const after = (...codes: string[]) => {
  const s = new Sticky();
  for (const c of codes) s.press(c);
  return s.buttons;
};
describe('sticky keys', () => {
  it('Q crouches until it is pressed again', () => {
    expect(after('KeyQ')).toBe(B.CROUCH);
    expect(after('KeyQ', 'KeyW', 'ShiftLeft')).toBe(B.CROUCH);
    expect(after('KeyQ', 'KeyQ')).toBe(0);
  });
  it('Caps Lock aims until it is pressed again', () => {
    expect(after('CapsLock')).toBe(B.ADS);
    expect(after('CapsLock', 'KeyQ')).toBe(B.ADS | B.CROUCH);
    expect(after('CapsLock', 'CapsLock')).toBe(0);
  });
  it('sprinting or another weapon stops aiming', () => {
    for (const k of ['ShiftLeft', 'ShiftRight', 'Digit2']) expect(after('CapsLock', k)).toBe(0);
  });
});
describe('one press counts once', () => {
  const count = (code: string, types: string[], mac: boolean) =>
    types.filter(type => isPress({ type, code, repeat: false }, mac)).length;
  it('on a Mac, where the second press of Caps Lock arrives as keyup', () => {
    expect(count('CapsLock', ['keydown', 'keyup'], true)).toBe(2);
    expect(count('KeyQ', ['keydown', 'keyup'], true)).toBe(1);
  });
  it('elsewhere, where each press sends both', () => {
    expect(count('CapsLock', ['keydown', 'keyup'], false)).toBe(1);
    expect(isPress({ type: 'keydown', code: 'KeyQ', repeat: true }, false)).toBe(false);
  });
});
