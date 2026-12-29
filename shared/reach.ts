/** Which prop a player would pick up. The server decides with it and the client shows its prompt with it. */
import { type V3, dot, len, norm, sub } from './math.ts';
import { type PropKind, propDef } from './props.ts';
import type { Box, World } from './world.ts';
const REACH = 2.4;
interface Loose {
  id: number;
  kind: PropKind;
  p: V3;
}
/**
 * What the ray hits comes first, then the closest prop within a narrow cone. Food and ammo win over both when they are
 * near the crosshair: they are so small that otherwise you would keep lifting the crate they lie on.
 */
export function reachProp<T extends Loose>(
  w: World,
  o: V3,
  d: V3,
  all: Iterable<T>,
  free: (x: T) => boolean, // nobody carries it
): T | null {
  const skip = (b: Box) => b.piece >= 0 && w.piece(b.piece).mat === 'invisible',
    h = w.raycast(o, d, REACH, skip);
  let best: T | null = null,
    score = 0;
  for (const x of all) {
    if (!propDef(x.kind).carry || !free(x)) continue;
    const r = sub(x.p, o),
      L = len(r),
      c = dot(r, d) / (L || 1),
      hit = h?.prop === x.id;
    if (!hit && (L > REACH + 0.2 || c <= 0.88)) continue;
    const s = c + (hit ? 1 : 0) + (propDef(x.kind).use && (hit || c > 0.985) ? 2 : 0);
    if (s <= score) continue;
    if (!hit) {
      const near = w.raycast(o, norm(r), L, b => skip(b) || b.prop === x.id);
      if (near && near.t <= L - 0.1) continue;
    }
    score = s;
    best = x;
  }
  return best;
}
