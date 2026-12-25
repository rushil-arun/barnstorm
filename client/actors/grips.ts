/** Where hands go on a carried prop, in the prop's own space. Shared by the first-person view and other players' bodies. */
import { type PropKind, propDef } from '../../shared/props.ts';
import { type Grip, type Side, grip } from './rig.ts';
export function propGrip(kind: PropKind, side: Side): Grip {
  const [x, y, z] = propDef(kind).h,
    s = side === 'Left' ? -1 : 1;
  // long things run along y across the body: overhand and underhand on the near rail
  if (kind === 'ladder' || kind === 'plank')
    return grip([x * (kind === 'ladder' ? 0.72 : 0.2), -s * 0.27, 0.075], [-0.35, s * 0.15, -1], [-1, 0, 0.1], 0.75);
  // wider than the arms: fists through the twine on the near face
  if (x > 0.55) return grip([s * 0.3, y * 0.12, z + 0.055], [-s * 0.25, -0.75, -0.6], [0, 0.6, -0.8], 0.92);
  return grip([s * (x + 0.03), -y * 0.25, Math.min(z * 0.35, 0.16) + 0.08], [-s * 0.08, -0.1, -1], [-s, 0.1, 0], 0.26);
}
