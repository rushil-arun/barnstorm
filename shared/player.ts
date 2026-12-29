/** The one way to advance a player by one input. Server simulation, client prediction and client replay all call this. */
import { B, type Input, type MoveState, type StepFx, stepMove } from './movement.ts';
import { type ArmState, type Shot, heavyOf, stepArms } from './combat.ts';
import type { PropKind } from './props.ts';
import type { World } from './world.ts';
/** `lower` = set down on purpose, `drop` = the hands were needed for something else, so it simply falls. */
export type HandAction = 'throw' | 'place' | 'lower' | 'drop' | 'use' | 'pickup';
export interface PlayerBody {
  move: MoveState;
  arms: ArmState;
}
export interface StepContext {
  frozen: boolean;
  held: PropKind | null;
} // held = what was carried before this input
export interface PlayerStep {
  inp: Input;
  fx: StepFx;
  shot: Shot | null;
  action: HandAction | null;
  kick: boolean;
}
const THROW_COOLDOWN = 0.4;
export function stepPlayer(s: PlayerBody, raw: Input, world: World, ctx: StepContext): PlayerStep {
  const inp = ctx.frozen ? { ...raw, buttons: 0 } : raw;
  const down = inp.buttons & ~s.move.prev;
  const wasOnZip = s.move.zip >= 0;
  const fx = stepMove(s.move, inp, world, heavyOf(ctx.held));
  let action: HandAction | null = null;
  if (ctx.held) {
    if (fx.zipOn) action = 'drop';
    else if (down & B.FIRE) action = 'throw';
    else if (down & B.PLACE) action = 'place';
    else if (down & (B.DROP | B.USE)) action = 'lower';
    else if (down & B.RELOAD) action = 'use';
  } else if (down & B.USE && !fx.zipOn && !wasOnZip) action = 'pickup';
  if (action === 'throw') s.arms.cool = THROW_COOLDOWN;
  const busy = ctx.held !== null || s.move.climbing || s.move.zip >= 0;
  const shot = stepArms(s.arms, inp, s.move, busy);
  return { inp, fx, shot, action, kick: (down & B.KICK) !== 0 };
}
