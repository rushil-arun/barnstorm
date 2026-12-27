/** Which keys do what, and telling a mouse from a trackpad. */
import { describe, expect, it } from 'vitest';
import { keyButtons, pointerFromButtons, pointerFromWheel } from '../client/input.ts';
import { B } from '../shared/movement.ts';

describe('keys', () => {
  it('jumps with Space, mouse or not', () => {
    for (const mouse of [true, false]) expect(keyButtons('Space', mouse)).toBe(B.JUMP);
  });
  it('scopes with Q only when there is no mouse, and always puts down', () => {
    expect(keyButtons('KeyQ', false)).toBe(B.DROP | B.SCOPE);
    expect(keyButtons('KeyQ', true)).toBe(B.DROP);
  });
});

describe('mouse or trackpad', () => {
  it.each([
    ['Mac wheel, slow notch', 4.000244140625, -120, 'mouse'],
    ['Mac wheel, fast spin', 312.4, -360, 'mouse'],
    ['Windows wheel', 100, -120, 'mouse'],
    ['trackpad swipe', 7, -21, 'trackpad'],
    ['trackpad swipe that lands on a notch', 40, -120, null],
    ['sideways swipe', 0, 0, null],
  ])('%s', (_, deltaY, wheelDeltaY, want) => {
    expect(pointerFromWheel({ deltaY, wheelDeltaY })).toBe(want);
  });
  it('knows the buttons a trackpad cannot press', () => {
    expect(pointerFromButtons({ button: 0, buttons: 1 })).toBeNull();
    expect(pointerFromButtons({ button: 2, buttons: 2 })).toBeNull(); // a two-finger click
    expect(pointerFromButtons({ button: 0, buttons: 3 })).toBe('mouse'); // firing while aiming
    expect(pointerFromButtons({ button: 3, buttons: 8 })).toBe('mouse');
  });
});
