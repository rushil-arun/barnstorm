import type { V3 } from './math.ts';
/** Loose objects. `h` = half extents of the collision box (y up, resting pose). Models are fitted to exactly this box. */
export interface PropDef {
  h: V3;
  mass: number;
  hp: number;
  mat: 'wood' | 'metal' | 'hay' | 'plastic' | 'rubber' | 'paper';
  shape: 'box' | 'cyl';
  carry: boolean;
  throwSpeed: number;
  blast?: { r: number; dmg: number };
  fuse?: number;
  /** Used from the hands with the reload key. `heal` = hit points; `ammo` = fills every gun's spare rounds; both use it up. */
  use?: { seconds: number; heal?: number; ammo?: true; dig?: true };
}
const d = (
  x: number,
  y: number,
  z: number,
  mass: number,
  hp: number,
  mat: PropDef['mat'],
  throwSpeed: number,
  o: Partial<PropDef> = {},
): PropDef => ({ h: [x / 2, y / 2, z / 2], mass, hp, mat, shape: 'box', carry: true, throwSpeed, ...o });
export const PROPS = {
  crate: d(1.15, 0.8, 0.8, 28, 120, 'wood', 11),
  crate_small: d(0.83, 0.45, 0.45, 12, 70, 'wood', 15),
  military: d(1.0, 0.6, 0.6, 32, 220, 'wood', 10),
  barrel: d(0.62, 0.93, 0.62, 30, 260, 'metal', 11, { shape: 'cyl' }),
  barrel_red: d(0.57, 0.88, 0.57, 26, 40, 'metal', 11, { shape: 'cyl', blast: { r: 5.5, dmg: 95 } }),
  wine_barrel: d(0.74, 0.88, 0.74, 34, 130, 'wood', 10, { shape: 'cyl' }),
  propane: d(0.34, 0.55, 0.34, 14, 25, 'metal', 14, { shape: 'cyl', blast: { r: 4.5, dmg: 80 } }),
  jerrycan: d(0.35, 0.46, 0.17, 7, 20, 'metal', 16, { blast: { r: 3.2, dmg: 55 } }),
  ladder: d(0.6, 3.4, 0.14, 16, 90, 'wood', 13),
  stepladder: d(0.5, 1.33, 0.9, 9, 60, 'wood', 14),
  hay: d(1.2, 0.55, 0.6, 18, 110, 'hay', 10),
  tyre: d(0.6, 0.2, 0.6, 11, 200, 'rubber', 15, { shape: 'cyl' }),
  bucket: d(0.34, 0.36, 0.34, 3, 25, 'wood', 18, { shape: 'cyl' }),
  milk_crate: d(0.5, 0.26, 0.4, 3, 25, 'plastic', 18),
  cardboard: d(0.52, 0.34, 0.39, 3, 12, 'paper', 16),
  chair: d(0.5, 1.0, 0.5, 6, 35, 'wood', 16),
  plank: d(0.24, 2.0, 0.06, 5, 40, 'wood', 17),
  apple: d(0.1, 0.1, 0.1, 1, 10, 'paper', 20, { use: { seconds: 1.4, heal: 20 } }),
  milk: d(0.11, 0.27, 0.11, 1.5, 10, 'plastic', 19, { shape: 'cyl', use: { seconds: 2, heal: 35 } }),
  pie: d(0.32, 0.09, 0.32, 1.5, 15, 'paper', 16, { shape: 'cyl', use: { seconds: 3, heal: 60 } }),
  ammo: d(0.3, 0.2, 0.17, 6, 300, 'metal', 15, { use: { seconds: 1.5, ammo: true } }),
  shovel: d(0.2, 0.08, 1.1, 3, 200, 'metal', 14, { use: { seconds: 0.9, dig: true } }),
  potato: d(0.12, 0.08, 0.085, 0.5, 10, 'paper', 20, { use: { seconds: 1.4, heal: 15 } }),
  bomb: d(0.42, 0.3, 0.3, 10, 1e9, 'metal', 9, { blast: { r: 9, dmg: 170 }, fuse: 5 }),
  grenade: d(0.09, 0.36, 0.09, 1, 1e9, 'metal', 17, {
    shape: 'cyl',
    carry: false,
    blast: { r: 5, dmg: 105 },
    fuse: 2.6,
  }),
} satisfies Record<string, PropDef>;
export type PropKind = keyof typeof PROPS;
export const PROP_KINDS = Object.keys(PROPS) as PropKind[];
/**
 * Tools, food and tins on the ground. Feet pass them: standing on one would shake them, because it slides and tips under
 * every step. By size, because that is all the collision world knows; live grenades are taller and still bounce off legs.
 */
export const underfoot = (h: readonly number[]) => h[1] < 0.14 && h[0] * h[1] * h[2] < 0.0025;
export const propDef = (k: PropKind): PropDef => PROPS[k];
