/** Contracts between client modules. Each module is built separately against these. */
import type * as THREE from 'three';
import type { Quat, V3 } from '../shared/math.ts';
import type { GameMap, Mat } from '../shared/map.ts';
import type { Hole } from '../shared/dig.ts';
import type { PropKind } from '../shared/props.ts';
import type { WeaponId } from '../shared/combat.ts';
import type { BotLevel, Cause, Mode, NetPlayer, Phase, PropState, RosterEntry, ShotHit } from '../shared/protocol.ts';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

// ---- client/assets.ts (assets agent). Loads public/assets; everything cached and awaited once behind the loading screen.
export interface PbrSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  arm: THREE.Texture;
} // arm: r=AO g=rough b=metal. RepeatWrapping, mipmapped, anisotropic
export interface Assets {
  tex(name: string): PbrSet; // e.g. 'red_brick_03'
  model(name: string): THREE.Group; // fresh clone sharing geometry/materials, e.g. 'grass_medium_01'
  prop(kind: PropKind): THREE.Group; // centred on its collision box, exactly fits PROPS[kind].h, max 2 draw calls
  gltf(name: string): { scene: THREE.Group; animations: THREE.AnimationClip[] }; // 'soldier' (skinned: clone with SkeletonUtils)
  hdr: THREE.DataTexture; // equirect sky, 1k HDR: use for lighting
  /** Sharp 4k visible sky, 8-bit with range compression. Decode a sample e: r = pow(e, 2.2); colour = r / (1.0 - r); same units as `hdr`. */
  sky: THREE.Texture;
}
export type LoadAssets = (
  renderer: THREE.WebGLRenderer,
  onProgress: (f: number, label: string) => void,
) => Promise<Assets>;

// ---- client/env/index.ts (environment agent): scene, light, sky, terrain, foliage, buildings, post-processing
export interface Environment {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Rendered after the world with its own depth, lit by the same sun/sky: put the first-person weapon here. */
  viewScene: THREE.Scene;
  viewCamera: THREE.PerspectiveCamera;
  sunDir: THREE.Vector3; // towards the sun
  breakPieces(ids: number[], at: V3, power: number): void; // hide + material-correct debris
  fallPieces(ids: number[]): void; // hide + topple as larger chunks
  resetPieces(dead: number[]): void; // exact state, no effects
  damageDecal(p: V3, n: V3, mat: Mat | 'ground' | 'metal' | 'wood', size: number, piece?: number): void; // bullet holes; removed with their piece
  scorch(p: V3, r: number): void;
  /** All holes there are now. `fresh` = the one just dug or deepened; without it every hole is new. `resetPieces` fills them. */
  dig(holes: readonly Hole[], fresh?: Hole): void;
  setQuality(q: Quality): void;
  resize(w: number, h: number, dpr: number): void;
  /** hurt/flash/ads 0..1 drive vignette, exposure and depth of field. */
  render(dt: number, fx: { hurt: number; flash: number; ads: number }): void;
  stats(): { draws: number; tris: number };
  /** Compiles every shader and uploads every texture now in either scene without freezing the page. Call once everything is added, before the first render. */
  warm(onProgress?: (f: number) => void): Promise<void>;
}
export type CreateEnvironment = (
  renderer: THREE.WebGLRenderer,
  assets: Assets,
  map: GameMap,
  q: Quality,
  onProgress?: (f: number) => void,
) => Promise<Environment>;

// ---- client/actors/index.ts (actors agent): loose props, other players, first-person arms+weapons, particles
export interface ViewState {
  weapon: WeaponId;
  ads: number;
  reload: number;
  reloadTotal: number;
  swap: number;
  speed: number;
  grounded: boolean;
  crouch: boolean;
  sprint: boolean;
  zip: boolean;
  climbing: boolean;
  held: PropKind | null;
  heldId: number; // -1 when empty-handed
  lookDX: number;
  lookDY: number;
  velY: number;
  using: number; // eating: 0 = not, up to 1 = finished
}
export interface Actors {
  syncProps(list: PropState[]): void; // full replace
  addProp(p: PropState): void;
  removeProp(id: number, broken: boolean): void; // broken: shatter effect
  poseProp(id: number, p: V3, q: Quat): void;
  propMesh(id: number): THREE.Object3D | undefined;
  armProp(id: number, fuse: number): void; // blinking light / fuse sparks
  /** Interpolated state of everyone except the local player, every frame. Creates/removes bodies as needed. */
  updatePlayers(list: NetPlayer[], info: Map<number, RosterEntry>, myTeam: 0 | 1, dt: number): void;
  killPlayer(id: number, dir: V3): void; // topple corpse, keep until respawnAll
  respawnAll(): void;
  updateView(v: ViewState, dt: number): void;
  viewFire(w: WeaponId): void;
  viewThrow(): void;
  viewKick(): void;
  showView(on: boolean): void;
  highlight(propId: number | null): void; // subtle rim on the prop under the crosshair
  shotFx(w: WeaponId, from: V3 | null, ends: V3[], hits: ShotHit[], matOf: (h: ShotHit) => string): void; // from null = own weapon muzzle. Tracers, impacts, smoke, blood puff
  explosion(at: V3, r: number, kind: PropKind): void;
  dust(at: V3, power: number): void;
  /** All holes there are now. `fresh` throws up earth there. */
  dig(holes: readonly Hole[], fresh?: Hole): void;
  update(dt: number, camera: THREE.Camera): void;
}
export type CreateActors = (env: Environment, assets: Assets, map: GameMap) => Promise<Actors>;

// ---- client/audio.ts (ui agent): fully synthesised WebAudio, 3D panned
export type Sound =
  | WeaponId
  | 'reload'
  | 'empty'
  | 'swap'
  | 'step_grass'
  | 'step_wood'
  | 'step_stone'
  | 'jump'
  | 'land'
  | 'slide'
  | 'zip'
  | 'pickup'
  | 'eat'
  | 'dig'
  | 'drink'
  | 'throw'
  | 'kick'
  | 'hit'
  | 'headshot'
  | 'kill'
  | 'hurt'
  | 'die'
  | 'break_wood'
  | 'break_brick'
  | 'break_metal'
  | 'break_glass'
  | 'thud'
  | 'boom'
  | 'beep'
  | 'countdown'
  | 'round_start'
  | 'round_win'
  | 'round_lose'
  | 'ricochet'
  | 'ui';
export interface AudioSys {
  unlock(): void;
  play(s: Sound, at?: V3, gain?: number): void;
  listener(p: V3, yaw: number, pitch: number): void;
  loop(name: 'zip' | 'wind', on: boolean): void;
  volume(v: number): void;
}
export type CreateAudio = () => AudioSys;

// ---- client/ui/index.ts (ui agent): DOM overlay only, no three.js
export interface Settings {
  name: string;
  sens: number;
  adsSens: number;
  verticalFovDeg: number;
  quality: Quality;
  volume: number;
  invertY: boolean;
  showStats: boolean;
} // persisted in localStorage
export interface UIHandlers {
  join(
    how: 'create' | 'code' | 'quick' | 'practice',
    mode: Mode,
    name: string,
    code: string | undefined,
    level: BotLevel,
  ): void;
  leave(): void;
  team(t: 0 | 1): void;
  ready(r: boolean): void;
  bots(on: boolean, level: BotLevel): void;
  start(): void;
  resume(): void;
  settings(s: Settings): void; // resume = user clicked to (re)capture the mouse
}
export interface HudState {
  hp: number;
  weapon: WeaponId;
  ammo: number;
  reserve: number;
  left: readonly number[]; // rounds left per slot, loaded and spare
  spread: number;
  ads: number;
  reload: number /*0..1, 0 = not*/;
  score: [number, number];
  myTeam: 0 | 1;
  round: number;
  timeLeft: number;
  alive: [number, number];
  prompt: string | null /* e.g. 'E  Pick up ladder' */;
  held: PropKind | null;
  heldHp: number;
  using: number; // 0 = not using the held thing up, 1 = done
  useful: boolean; // using it would help
  yaw: number;
  scoped: boolean;
  spectating: string | null;
}
export interface UI {
  settings: Settings;
  loading(f: number, label: string): void;
  loaded(): void;
  menu(): void;
  lobby(code: string, mode: Mode, players: RosterEntry[], me: number, bots: boolean, level: BotLevel): void;
  game(): void;
  paused(on: boolean): void;
  error(msg: string): void;
  hud(h: HudState): void;
  phase(p: Phase, round: number, score: [number, number], winner: number, myTeam: 0 | 1): void;
  countdown(n: number): void;
  hitEnemy(victim: number, dmg: number, head: boolean, kill: boolean): void; // hits on one victim in quick succession add up
  damageFrom(angle: number): void; // radians relative to view, 0 = ahead, positive = right
  kill(killer: string, victim: string, cause: Cause, head: boolean, killerTeam: 0 | 1 | -1, mine: boolean): void;
  scoreboard(show: boolean, players: RosterEntry[], score: [number, number], myTeam: 0 | 1): void;
  matchEnd(won: boolean, players: RosterEntry[], score: [number, number], myTeam: 0 | 1): void;
  stats(s: { fps: number; ping: number; loss: number; transport: string; draws: number; tris: number }): void;
}
export type CreateUI = (h: UIHandlers) => UI;
