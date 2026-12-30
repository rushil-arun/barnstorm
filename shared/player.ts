/** The one way to advance a player by one input. Server simulation, client prediction and client replay all call this. */
import { B, type Input, type MoveState, type StepFx, stepMove } from './movement.ts';
import { type ArmState, type Shot, heavyOf, stepArms } from './combat.ts';
import { type PropKind, propDef } from './props.ts';
import type { World } from './world.ts';
export type HandAction = 'throw' | 'place' | 'drop' | 'use' | 'pickup';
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
    else if (down & (B.DROP | B.USE)) action = 'drop';
    else if ((propDef(ctx.held).use?.dig ? inp.buttons : down) & B.RELOAD) action = 'use'; // keep digging while held
  } else if (down & B.USE && !fx.zipOn && !wasOnZip) action = 'pickup';
  if (action === 'throw') s.arms.cool = THROW_COOLDOWN;
  const busy = ctx.held !== null || s.move.climbing || s.move.zip >= 0;
  const shot = stepArms(s.arms, inp, s.move, busy);
  return { inp, fx, shot, action, kick: (down & B.KICK) !== 0 };
}
