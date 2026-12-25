/** Structural connectivity: which pieces touch, so that anything no longer connected to an anchor collapses. Computed once per process. */
import { type V3, dot, cross } from '../shared/math.ts';
import { type GameMap, buildMap } from '../shared/map.ts';
import { type Box, makeBox } from '../shared/world.ts';

/** Oriented box overlap (separating axis test) with both boxes grown by eps/2. */
export function obbOverlap(a: Box, b: Box, eps = 0): boolean {
  const d: V3 = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]],
    A = [a.ax, a.ay, a.az],
    C = [b.ax, b.ay, b.az];
  const sep = (ax: V3) => {
    const l = Math.hypot(ax[0], ax[1], ax[2]);
    if (l < 1e-4) return false;
    let r = eps * l;
    for (let i = 0; i < 3; i++) r += a.h[i] * Math.abs(dot(A[i], ax)) + b.h[i] * Math.abs(dot(C[i], ax));
    return Math.abs(dot(d, ax)) > r;
  };
  for (const x of A) if (sep(x)) return false;
  for (const x of C) if (sep(x)) return false;
  for (const x of A) for (const y of C) if (sep(cross(x, y))) return false;
  return true;
}
export interface Structure {
  adj: number[][];
  groups: Map<string, number[]>;
}
export function buildStructure(map: GameMap): Structure {
  const boxes = map.pieces.map(p => makeBox(p.p, p.h, p.q, p.id)),
    adj: number[][] = map.pieces.map(() => []),
    groups = new Map<string, number[]>();
  for (const p of map.pieces) {
    const g = groups.get(p.group);
    if (g) g.push(p.id);
    else groups.set(p.group, [p.id]);
  }
  for (const ids of groups.values())
    for (let i = 0; i < ids.length; i++)
      for (let k = i + 1; k < ids.length; k++) {
        const a = boxes[ids[i]],
          b = boxes[ids[k]],
          r = a.r + b.r + 0.12;
        if ((a.p[0] - b.p[0]) ** 2 + (a.p[1] - b.p[1]) ** 2 + (a.p[2] - b.p[2]) ** 2 > r * r) continue;
        if (obbOverlap(a, b, 0.09)) {
          adj[ids[i]].push(ids[k]);
          adj[ids[k]].push(ids[i]);
        }
      }
  return { adj, groups };
}
/** Live pieces of a group with no path to a live anchor. */
export function unsupported(map: GameMap, st: Structure, alive: Uint8Array, group: string): number[] {
  const ids = st.groups.get(group) ?? [],
    seen = new Set<number>(),
    stack: number[] = [];
  for (const id of ids)
    if (alive[id] && map.pieces[id].anchor) {
      seen.add(id);
      stack.push(id);
    }
  while (stack.length)
    for (const n of st.adj[stack.pop()!])
      if (alive[n] && !seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
  return ids.filter(id => alive[id] && !seen.has(id));
}
export const MAP = buildMap();
export const STRUCT = buildStructure(MAP);
