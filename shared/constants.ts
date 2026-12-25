export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const INTERP_TICKS = 3;            // remote entities render this far in the past
export const MAX_REWIND_TICKS = 18;       // lag compensation cap: 300 ms
export const PLAYER_R = 0.34, STAND_H = 1.8, CROUCH_H = 1.15, EYE_BELOW_TOP = 0.14, HEAD_R = 0.17;
export const MAX_HP = 100;
export const ROUNDS_TO_WIN = 5, ROUND_SECONDS = 120, COUNTDOWN_SECONDS = 4, ROUND_END_SECONDS = 4, MATCH_END_SECONDS = 12;
export const BOUNDS = { x: 38, z: 32 };   // playable half extents
export const MAX_LOOSE_PROPS = 110;
