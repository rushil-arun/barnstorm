/** Where hands go on a carried prop, in the prop's own space. Shared by the first-person view and other players' bodies. */
import { type PropKind, propDef } from '../../shared/props.ts';
import { type Grip, type Side, grip } from './rig.ts';
export const oneHanded = (k: PropKind) => propDef(k).h[0] < 0.08;
export function propGrip(kind: PropKind, side: Side): Grip {
  const [x, y, z] = propDef(kind).h,
    s = side === 'Left' ? -1 : 1;
  // carried flat across the body: overhand on the near rail
  if (kind === 'ladder') return grip([-x - 0.06, -s * 0.27, 0.05], [1, s * 0.12, -0.35], [0.1, 0, -1], 0.8);
  if (kind === 'plank') return grip([x + 0.022, -s * 0.27, 0.07], [-0.4, s * 0.15, -1], [-1, 0, 0.2], 0.8);
  // one hand on the crosspiece at the end, the other under the middle of the handle
  if (kind === 'shovel')
    return side === 'Right'
      ? grip([0.0, 0.062, z + 0.012], [0, -0.5, -0.9], [0, -1, 0.1], 0.85)
      : grip([-0.03, 0.075, 0.02], [0.8, -0.1, -0.6], [0.15, -1, 0], 0.9);
  // fists through the twine on the near face
  if (kind === 'hay') return grip([s * 0.3, y * 0.12, z + 0.055], [-s * 0.25, -0.75, -0.6], [0, 0.6, -0.8], 0.92);
  // small enough for one hand; the other hangs out of the way, or it would hide the thing
  if (oneHanded(kind))
    return side === 'Right'
      ? grip([x + 0.026, -y * 0.35 - 0.055, 0.055], [-0.12, 0.1, -1], [-1, 0.1, 0.1], 0.6)
      : grip([-0.3, -0.42, 0.12], [0.1, -0.5, -0.8], [1, 0, 0], 0.4);
  // deep boxes: palms on the near corners; the far part of the sides is out of reach
  if (z > 0.32) return grip([s * (x + 0.005), -y * 0.3, z + 0.02], [-s * 0.05, 0.05, -1], [-s, 0, 0], 0.3);
  return grip([s * (x + 0.03), -y * 0.25, Math.min(z * 0.35, 0.16) + 0.08], [-s * 0.08, -0.1, -1], [-s, 0.1, 0], 0.26);
}
