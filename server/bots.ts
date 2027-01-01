/** Bots emit ordinary Inputs, so they obey exactly the same rules as humans: line of sight, reaction time, turn speed and aim error. */
import {
  type V3,
  add,
  addScaled,
  clamp,
  dist,
  dot,
  len,
  norm,
  scale,
  sub,
  viewDir,
  wrapAngle,
} from '../shared/math.ts';
import { DT, MAX_HP } from '../shared/constants.ts';
import { World } from '../shared/world.ts';
import type { BotLevel } from '../shared/protocol.ts';
import { B, type Input, eyePos } from '../shared/movement.ts';
import { SLOTS, WEAPONS } from '../shared/combat.ts';
import { propDef } from '../shared/props.ts';
import { BARN, HOUSE, SHED, SILO } from '../shared/map.ts';
import { MAP } from './structure.ts';
import type { Player, Prop, Sim } from './sim.ts';

// ---- waypoint graph: hand-placed nodes, edges validated once against the intact map
const hx0 = HOUSE.x - HOUSE.w / 2,
  hz0 = HOUSE.z - HOUSE.l / 2,
  hz1 = HOUSE.z + HOUSE.l / 2,
  bx0 = BARN.x - BARN.w / 2,
  bx1 = BARN.x + BARN.w / 2,
  bz0 = BARN.z - BARN.l / 2,
  bz1 = BARN.z + BARN.l / 2,
  stair = HOUSE.x + HOUSE.w / 2 - 0.95;
const N: V3[] = [
  [-31, 0, 20],
  [-27, 0, 11],
  [-27, 0, 0],
  [-27, 0, -13],
  [-32, 0, -22],
  [-15, 0, 19],
  [-15, 0, 13],
  [-15, 0, -13],
  [-15, 0, -21],
  [-6, 0, 0],
  [-6, 0, 8],
  [-6, 0, 21],
  [-6, 0, -14],
  [1, 0, -13],
  [4, 0, -22],
  [3, 0, -5],
  [1, 0, 5],
  [5, 0, 20],
  [5, 0, 1],
  [9.6, 0, 6],
  [8, 0, 14.5],
  [9, 0, -9],
  [9, 0, -19],
  [15, 0, 2],
  [25, 0, 2],
  [26, 0, -9],
  [27, 0, 12],
  [27, 0, 22],
  [17, 0, 22],
  [31, 0, -22],
  [19.6, 0, -17],
  [17, 0, 8.5],
  [10, 0, 27],
  // east field and its hay barn
  [35, 0, 6.5],
  [41, 0, 7.5],
  [35, 0, -10.2],
  [41, 0, -10],
  [48, 0, 5],
  [48, 0, -1],
  [48, 0, -9],
  [48, 0, -18],
  [54.5, 0, -9],
  [42, 0, -24],
  [52, 0, -28],
  [41, 0, 20],
  [48, 0, 21],
  [55, 0, 17],
  [55, 0, 4],
  // barn interior
  [BARN.x, 0, bz1 - 1.2],
  [BARN.x, 0, bz0 + 1.2],
  [BARN.x, 0, 4.5],
  [BARN.x, 0, -3],
  [bx1 - 1.2, 0, 0],
  [bx0 + 1.2, 0, 7.4],
  [BARN.x - 3, 0, 5.6],
  [-12, 0, 0],
  [bx0 + 1.2, 3.16, -3],
  [BARN.x, 3.16, -4],
  [BARN.x, 3.16, -8.4],
  // house
  [HOUSE.x - 2.4, 0, hz1 + 1.4],
  [HOUSE.x - 2.4, 0, hz1 - 1.4],
  [HOUSE.x + 2.6, 0, hz0 - 1.4],
  [HOUSE.x + 2.6, 0, hz0 + 1.4],
  [HOUSE.x - 1, 0, HOUSE.z],
  [HOUSE.x + 1.9, 0, HOUSE.z],
  [HOUSE.x + 2.2, 0, HOUSE.z + 3.6],
  [stair, 0, HOUSE.z + 3.7],
  [stair, 3.07, HOUSE.z - 3.6],
  [HOUSE.x + 1.9, 3.07, HOUSE.z - 2.4],
  [HOUSE.x + 1.8, 3.07, HOUSE.z + 1.5],
  [HOUSE.x - 1.75, 3.07, HOUSE.z + 0.6],
  [HOUSE.x - 4.4, 3.07, HOUSE.z + 0.4],
  [hx0 - 0.9, 3.07, HOUSE.z],
  // shed
  [SHED.x - 5.6, 0, SHED.z],
  [SHED.x - 1, 0, SHED.z + 0.5],
  [SHED.x, 0, SHED.z - 2.4],
  [SHED.x, 0, SHED.z - 4.9],
];
const FORCED: [V3, V3][] = [
  [
    [bx0 + 1.2, 0, 7.4],
    [bx0 + 1.2, 3.16, -3],
  ],
  [
    [stair, 0, HOUSE.z + 3.7],
    [stair, 3.07, HOUSE.z - 3.6],
  ],
];
void SILO;
interface Graph {
  n: V3[];
  e: [number, number][][];
}
let graph: Graph | null = null;
const nodeAt = (p: V3) => N.reduce((b, n, i) => (dist(n, p) < dist(N[b], p) ? i : b), 0);
function walkable(w: World, a: V3, b: V3): boolean {
  if (Math.abs(a[1] - b[1]) > 0.3) return false;
  const d = sub(b, a),
    L = len(d),
    u = norm(d),
    s: V3 = [-u[2] * 0.36, 0, u[0] * 0.36];
  for (const y of [0.5, 1.0, 1.6])
    for (const k of [-1, 0, 1]) {
      const o = add([a[0], a[1] + y, a[2]], scale(s, k));
      if (w.raycast(o, u, L)) return false;
    }
  if (a[1] > 1)
    for (let t = 0; t < L; t += 0.4) {
      const h = w.raycast(add(addScaled(a, u, t), [0, 0.5, 0]), [0, -1, 0], 1);
      if (!h) return false;
    } // no gaps upstairs
  return true;
}
export function navGraph(): Graph {
  if (graph) return graph;
  const w = new World(MAP),
    e: [number, number][][] = N.map(() => []);
  for (let i = 0; i < N.length; i++)
    for (let k = i + 1; k < N.length; k++) {
      const L = dist(N[i], N[k]);
      if (L < 21 && walkable(w, N[i], N[k])) {
        e[i].push([k, L]);
        e[k].push([i, L]);
      }
    }
  for (const [a, b] of FORCED) {
    const i = nodeAt(a),
      k = nodeAt(b),
      L = dist(a, b);
    e[i].push([k, L]);
    e[k].push([i, L]);
  }
  return (graph = { n: N, e });
}
export function route(from: number, to: number, jitter: () => number): number[] {
  const g = navGraph(),
    D = g.n.map(() => Infinity),
    P = g.n.map(() => -1),
    done = new Set<number>();
  D[from] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < D.length; i++) if (!done.has(i) && D[i] < Infinity && (u < 0 || D[i] < D[u])) u = i;
    if (u < 0 || u === to) break;
    done.add(u);
    for (const [v, L] of g.e[u]) {
      const d = D[u] + L * (0.8 + jitter() * 0.5);
      if (d < D[v]) {
        D[v] = d;
        P[v] = u;
      }
    }
  }
  if (D[to] === Infinity) return [];
  const r = [to];
  while (r[0] !== from) r.unshift(P[r[0]]);
  return r;
}
const HUNGRY = 60, // hit points below which a bot looks for food once the shooting stops
  FORAGE = 30; // metres it goes for it
const SIGHT = 28; // metres at which a quiet enemy is noticed
/** What separates the tiers. Angles in radians, times in seconds. */
interface Skill {
  react: number; // from seeing someone to the first shot
  settle: number; // aiming error at first sight, which fades while the target stays in view
  sway: number; // error that never fades
  turn: number; // radians per second
  burst: number; // longest burst
  aimAt: number; // share of the target's height
}
const SKILL: Record<BotLevel, Skill> = {
  easy: { react: 1.3, settle: 0.34, sway: 0.075, turn: 4.5, burst: 0.25, aimAt: 0.6 },
  medium: { react: 0.68, settle: 0.162, sway: 0.028, turn: 6.9, burst: 0.39, aimAt: 0.66 },
  hard: { react: 0.36, settle: 0.07, sway: 0.01, turn: 10, burst: 0.65, aimAt: 0.74 },
};
export class Bot {
  seq = 0;
  private skill = SKILL.medium;
  private path: number[] = [];
  private target: Player | null = null;
  private seen = 0;
  private lastSeen: V3 | null = null;
  private lastSeenAge = 99;
  private err: [number, number] = [0, 0];
  private errT = 0;
  private strafe = 1;
  private strafeT = 0;
  private stuck = 0;
  private stuckN = 0;
  private last: V3 = [0, 0, 0];
  private yaw = 0;
  private pitch = 0;
  private burst = 0;
  private rest = 0;
  private nadeCd: number;
  private carry = 0;
  private carryCd: number;
  private slot = 0;
  private spray = false; // carries the submachine gun up close
  private prevB = 0;
  private scan = 0;
  private lastHp = 100;
  private visT = 0;
  private visible = false;
  private hold = 0; // seconds left watching from the current spot
  private flee = 0; // seconds left falling back to cover
  private fled = false; // one retreat per fight
  private food: Prop | null = null; // on the way to eat this
  private foodT = 0; // seconds left before giving up on it, or until the next look around
  private refused = new Set<number>(); // food that could not be reached
  private rand: () => number;
  constructor(rand: () => number, level: BotLevel) {
    this.rand = rand;
    this.nadeCd = 4 + rand() * 10;
    this.carryCd = 4 + rand() * 12;
    this.setLevel(level);
  }
  setLevel(level: BotLevel) {
    // No two bots are quite alike, but a tier never overlaps the next.
    const k = 0.85 + this.rand() * 0.3,
      s = SKILL[level];
    this.skill = { ...s, react: s.react * k, settle: s.settle * k, sway: s.sway * k };
  }
  reset(yaw: number) {
    this.path = [];
    this.target = null;
    this.lastSeen = null;
    this.lastSeenAge = 99;
    this.yaw = yaw;
    this.pitch = 0;
    this.carry = 0;
    this.spray = this.rand() < 0.4;
    this.slot = this.spray ? 5 : this.rand() < 0.4 ? 1 : 0;
    this.lastHp = 100;
    this.nadeCd = 6 + this.rand() * 25;
    this.hold = this.rand() * 2;
    this.flee = 0;
    this.fled = false;
    this.food = null;
    this.foodT = 0;
    this.refused.clear();
  }
  private sees(sim: Sim, me: Player, o: Player): boolean {
    const e = eyePos(me.move);
    for (const y of [o.move.h - 0.2, o.move.h * 0.5]) {
      const to: V3 = [o.move.p[0], o.move.p[1] + y, o.move.p[2]],
        r = sub(to, e),
        L = len(r);
      const h = sim.world.raycast(e, norm(r), L);
      if (!h) return true;
    }
    return false;
  }
  /** Patrol in legs of 8-26 m, so bots work their way across the map instead of charging through the middle. */
  private nearbyGoal(from: V3): V3 {
    const legs = navGraph().n.filter(n => dist(n, from) > 8 && dist(n, from) < 26);
    return legs[(this.rand() * legs.length) | 0] ?? [0, 0, 0];
  }
  /** Path to the closest waypoint the enemy cannot see. */
  private coverFrom(sim: Sim, me: Player, foe: Player): number[] | null {
    const g = navGraph(),
      eye = eyePos(foe.move),
      order = g.n.map((n, i) => [dist(n, me.move.p), i]).sort((a, b) => a[0] - b[0]);
    for (const [d, i] of order) {
      if (d > 16) break;
      const r = sub(add(g.n[i], [0, 1.2, 0]), eye);
      if (d > 2 && sim.world.raycast(eye, norm(r), len(r))) {
        const path = route(order[0][1], i, this.rand);
        if (path.length) return path;
      }
    }
    return null;
  }
  /** The waypoint to start from: the nearest one in a straight line without a wall. */
  private startNode(sim: Sim, p: V3): number {
    const g = navGraph(),
      near = g.n
        .map((n, i) => [dist(n, p) + Math.abs(n[1] - p[1]) * 6, i])
        .sort((x, y) => x[0] - y[0])
        .slice(0, 5)
        .map(x => x[1]),
      o = add(p, [0, 0.9, 0]);
    return (
      near.find(i => {
        const r = sub(add(g.n[i], [0, 0.9, 0]), o);
        return !sim.world.raycast(o, norm(r), len(r));
      }) ?? near[0]
    );
  }
  /** The nearest food that lies in sight of a waypoint, and the way there. */
  private findFood(sim: Sim, me: Player): { food: Prop; path: number[] } | null {
    const g = navGraph(),
      from = me.move.p,
      list = [...sim.props.values()]
        .filter(p => propDef(p.kind).use?.heal && !p.holder && !this.refused.has(p.id) && dist(p.p, from) < FORAGE)
        .sort((a, b) => dist(a.p, from) - dist(b.p, from));
    for (const food of list) {
      let to = -1,
        best = 4;
      g.n.forEach((n, i) => {
        const up = food.p[1] - n[1],
          d = Math.hypot(food.p[0] - n[0], food.p[2] - n[2]);
        if (d > best || up < -1.1 || up > 1.5) return;
        const eye = add(n, [0, 1.5, 0]),
          r = sub(food.p, eye),
          h = sim.world.raycast(eye, norm(r), len(r));
        if (h && h.prop !== food.id) return;
        best = d;
        to = i;
      });
      const path = to < 0 ? [] : route(this.startNode(sim, from), to, this.rand);
      if (path.length) return { food, path };
      this.refused.add(food.id);
    }
    return null;
  }
  think(sim: Sim, me: Player): Input {
    const m = me.move,
      e = eyePos(m);
    let b = 0;
    const press = (x: number) => {
      if (!(this.prevB & x)) b |= x;
    };
    if (sim.frozen) {
      this.last = [...m.p];
      return { seq: ++this.seq, buttons: 0, yaw: this.yaw, pitch: 0, slot: this.slot };
    }
    // ---- perception at 10 Hz: field of view, line of sight, gunfire nearby
    if ((this.visT -= DT) <= 0) {
      this.visT = 0.1;
      let best: Player | null = null,
        bd = Infinity;
      const hurt = me.hp < this.lastHp;
      this.lastHp = me.hp;
      for (const o of sim.players.values()) {
        if (o.team === me.team || !o.alive) continue;
        const r = sub(o.move.p, m.p),
          L = len(r),
          facing = dot(norm(r), viewDir(this.yaw, 0));
        if (L > SIGHT && o.fireFlag === 0 && o !== this.target) continue;
        const noticed = (facing > 0.5 && L < SIGHT) || L < 4 || (o.fireFlag > 0 && L < 40) || hurt || o === this.target;
        if (noticed && L < bd && this.sees(sim, me, o)) {
          best = o;
          bd = L;
        } else if (o.fireFlag > 0 && L < 35 && this.lastSeenAge > 2 && !best) {
          this.lastSeen = add(o.move.p, [(this.rand() - 0.5) * 6, 0, (this.rand() - 0.5) * 6]);
          this.lastSeenAge = 1;
          this.path = [];
        }
      }
      if (best !== this.target && best) {
        this.seen = 0;
        this.err = [(this.rand() - 0.5) * 0.24, (this.rand() - 0.5) * 0.12];
      }
      if (best) {
        this.target = best;
        this.visible = true;
      } else {
        this.visible = false;
        if (this.lastSeenAge > 0.6) this.target = null;
      }
    }
    const t = this.target?.alive ? this.target : null,
      vis = !!t && this.visible;
    this.lastSeenAge += DT;
    if (t && vis) {
      this.lastSeen = [...t.move.p];
      this.lastSeenAge = 0;
      this.seen += DT;
    }
    this.nadeCd -= DT;
    this.carryCd -= DT;
    let goalYaw = this.yaw,
      goalPitch = 0,
      moveYaw: number | null = null,
      sprint = false;
    const D = t ? dist(t.move.p, m.p) : 99,
      react = this.skill.react;
    // ---- aiming with drifting error that tightens the longer the target stays in view
    if (t && vis) {
      if ((this.errT -= DT) <= 0) {
        this.errT = 0.22;
        const s = this.skill.settle / (0.6 + this.seen * 0.6) + this.skill.sway + 0.02 * Math.min(1, len(t.move.v) / 7);
        this.err = [
          this.err[0] * 0.3 + (this.rand() - 0.5) * 2.4 * s,
          this.err[1] * 0.3 + (this.rand() - 0.5) * 1.5 * s,
        ];
      }
      const c: V3 = [t.move.p[0], t.move.p[1] + t.move.h * this.skill.aimAt, t.move.p[2]],
        r = sub(c, e);
      goalYaw = Math.atan2(-r[0], -r[2]) + this.err[0];
      goalPitch = Math.atan2(r[1], Math.hypot(r[0], r[2])) + this.err[1];
      if (me.held) {
        goalPitch += 0.05 + D * 0.012;
      }
    }
    const a = me.arms,
      w = WEAPONS[SLOTS[a.slot]];
    if (!me.held && t && vis) {
      const want =
        this.spray && D < 20 && a.ammo[5] + a.reserve[5] > 0
          ? 5
          : D < 9 && a.ammo[1] + a.reserve[1] > 0
            ? 1
            : a.ammo[0] === 0 && D < 25 && a.ammo[2] > 0
              ? 2
              : a.ammo[0] + a.reserve[0] > 0
                ? 0
                : a.ammo[2] + a.reserve[2] > 0
                  ? 2
                  : 3;
      const drawing = this.slot === 4 && this.nadeCd < 0; // keep the grenade out until it is thrown
      if (a.reload === 0 && a.swap === 0 && !drawing) this.slot = want;
    }
    if (!t && this.slot === 4) this.slot = 0;
    // ---- movement: fight, fall back when badly hurt, otherwise patrol and hold positions
    this.flee -= DT;
    if (!t && this.lastSeenAge > 6) this.fled = false;
    if (t && vis && me.hp < 50 && !this.fled && D > 5) {
      const cover = this.coverFrom(sim, me, t);
      this.fled = true;
      if (cover) {
        this.path = cover;
        this.flee = 3;
      }
    }
    // ---- hurt, and nobody about: fetch something to eat
    this.foodT -= DT;
    const safe = !vis && this.lastSeenAge > 3 && this.flee <= 0;
    if (this.food && (!safe || me.held || this.food.holder || !sim.props.has(this.food.id) || this.foodT < 0)) {
      if (this.foodT < 0) this.refused.add(this.food.id);
      this.food = null;
      this.path = [];
      this.foodT = 1;
    }
    if (safe && !me.held && !this.food && me.hp < HUNGRY && this.foodT < 0) {
      const f = this.findFood(sim, me);
      this.foodT = f ? 20 : 3;
      if (f) {
        this.food = f.food;
        this.path = f.path;
        this.hold = 0;
      }
    }
    const eats = safe && !!me.held && !!propDef(me.held.kind).use?.heal && me.hp < MAX_HP;
    if (eats) {
      this.carry = 1;
      if (!me.usedAt) press(B.RELOAD);
    } else if (this.food && !this.path.length) {
      const r = sub(this.food.p, e),
        far = Math.hypot(r[0], r[2]);
      goalYaw = Math.atan2(-r[0], -r[2]);
      goalPitch = Math.atan2(r[1], far);
      if (far > 1) moveYaw = goalYaw;
      if (sim.aimedProp(me) === this.food) {
        press(B.USE);
        this.carry = 6;
      }
    } else if (t && vis && D < 32 && this.flee <= 0) {
      if ((this.strafeT -= DT) <= 0) {
        this.strafeT = 0.45 + this.rand() * 0.9;
        this.strafe = this.rand() < 0.18 ? 0 : -this.strafe || 1;
        if (this.rand() < 0.1) press(B.JUMP);
      }
      const ideal = a.slot === 1 ? 5 : a.slot === 3 ? 1 : 14,
        back = a.reload > 0 || D < ideal * 0.55,
        fwd = !back && D > ideal * 1.35;
      if (fwd) b |= B.FWD;
      if (back) b |= B.BACK;
      if (this.strafe > 0) b |= B.RIGHT;
      if (this.strafe < 0) b |= B.LEFT;
      this.path = [];
    } else {
      if (vis || this.lastSeenAge < 1) this.hold = 0;
      if (!this.path.length && this.hold > 0) {
        this.hold -= DT;
        this.scan += DT;
        goalYaw = this.yaw + Math.sin(this.scan * 0.9) * 0.35;
      } else if (!this.path.length) {
        const g = navGraph();
        const enemies = [...sim.players.values()].filter(o => o.team !== me.team && o.alive);
        let goal: V3;
        if (this.lastSeen && this.lastSeenAge < 8) goal = this.lastSeen;
        else if (enemies.length && this.rand() < 0.12)
          goal = add(enemies[0].move.p, [(this.rand() - 0.5) * 30, 0, (this.rand() - 0.5) * 30]);
        else goal = this.nearbyGoal(m.p);
        const to = g.n.reduce(
          (k, n, i) =>
            dist(n, goal) + Math.abs(n[1] - goal[1]) * 3 < dist(g.n[k], goal) + Math.abs(g.n[k][1] - goal[1]) * 3
              ? i
              : k,
          0,
        );
        this.path = route(this.startNode(sim, m.p), to, this.rand);
        if (this.path.length > 1 && dist(g.n[this.path[0]], m.p) < 1) this.path.shift();
        if (this.lastSeenAge < 8 && this.path.length <= 1) this.lastSeenAge = 99;
      }
      const n = this.path.length ? navGraph().n[this.path[0]] : null;
      if (n) {
        const dx = n[0] - m.p[0],
          dz = n[2] - m.p[2];
        if (Math.hypot(dx, dz) < 0.6) {
          this.path.shift();
          if (!this.path.length) this.hold = this.flee > 0 ? 3 : 1.5 + this.rand() * 5;
        } else moveYaw = Math.atan2(-dx, -dz);
      }
      if (moveYaw !== null) {
        sprint = this.lastSeenAge > 3 && this.scan % 9 < 3.5;
        if (!vis) {
          this.scan += DT;
          goalYaw = moveYaw + (sprint ? 0 : Math.sin(this.scan * 1.7) * 0.5);
        }
      }
      if (a.reload === 0 && a.ammo[a.slot] < w.mag * 0.5 && a.reserve[a.slot] > 0) press(B.RELOAD);
    }
    // ---- human turn speed
    const rate = this.skill.turn * DT,
      dy = wrapAngle(goalYaw - this.yaw),
      dp = goalPitch - this.pitch;
    this.yaw += clamp(dy * 0.22, -rate, rate);
    this.pitch = clamp(this.pitch + clamp(dp * 0.22, -rate, rate), -1.4, 1.4);
    if (moveYaw !== null) {
      const r = wrapAngle(moveYaw - this.yaw);
      if (Math.cos(r) > 0.38) b |= B.FWD;
      if (Math.cos(r) < -0.38) b |= B.BACK;
      if (Math.sin(r) > 0.38) b |= B.LEFT;
      if (Math.sin(r) < -0.38) b |= B.RIGHT;
      if (sprint && Math.cos(r) > 0.8) b |= B.SPRINT;
    }
    // ---- trigger discipline
    if (t && vis && this.seen > react && !me.held) {
      const aim = Math.hypot(wrapAngle(goalYaw - this.yaw), goalPitch - this.pitch),
        tol = a.slot === 3 ? 0.4 : 0.05 + (0.6 / Math.max(D, 3)) * 0.6;
      if (D > 12 && w.zoom > 1.3 && a.reload === 0) b |= B.ADS;
      if (this.nadeCd < 0 && D > 9 && D < 22 && a.ammo[4] > 0 && a.reload === 0) {
        this.slot = 4;
      }
      if (this.slot === 4 && a.slot === 4) {
        if (this.nadeCd > 0 || a.ammo[4] === 0)
          this.slot = 0; // thrown on an earlier tick: switch back only now
        else if (a.swap === 0) {
          this.pitch += 0.1;
          press(B.FIRE);
          this.nadeCd = 18 + this.rand() * 15;
        }
      } else if (aim < tol && this.rest <= 0 && D < (a.slot === 3 ? 2.4 : a.slot === 1 ? 18 : 90)) {
        if (w.auto) b |= B.FIRE;
        else press(B.FIRE);
        this.burst += DT;
        if (this.burst > this.skill.burst) {
          this.burst = 0;
          this.rest = 0.5 + this.rand() * 0.7;
        }
      }
    }
    this.rest -= DT;
    // ---- improvised weapons: grab something handy and hurl it
    if (!me.held && !this.food && this.carryCd < 0 && !(t && vis && D < 7)) {
      const p = sim.aimedProp(me);
      if (p && propDef(p.kind).mass > 8 && propDef(p.kind).mass < 33 && p.kind !== 'bomb' && !p.fixed) {
        press(B.USE);
        this.carry = 6;
      }
    }
    if (me.held) {
      this.carry -= DT;
      if (t && vis && D < 11 && this.seen > react) {
        press(B.FIRE);
        this.carryCd = 15 + this.rand() * 15;
      } else if (this.carry < 0 || (t && vis && D > 16)) {
        press(B.DROP);
        this.carryCd = 15 + this.rand() * 15;
      }
    }
    // ---- unstick: jump, kick, side-step, then replan
    if (b & (B.FWD | B.BACK | B.LEFT | B.RIGHT)) {
      const moved = Math.hypot(m.p[0] - this.last[0], m.p[2] - this.last[2]);
      this.stuck = moved < 0.02 ? this.stuck + DT : Math.max(0, this.stuck - DT * 2);
    }
    this.last = [...m.p];
    if (this.stuck > 0.35) {
      press(B.JUMP);
      if (this.stuck > 0.6) press(B.KICK);
      if (this.stuck > 0.8) {
        b &= ~(B.LEFT | B.RIGHT | B.FWD);
        b |= this.stuckN % 2 ? B.LEFT : B.RIGHT;
        b |= this.stuckN % 3 ? 0 : B.BACK;
      }
      if (this.stuck > 1.5) {
        this.stuck = 0;
        this.stuckN++;
        this.path = [];
      }
    }
    this.prevB = b;
    return { seq: ++this.seq, buttons: b, yaw: this.yaw, pitch: this.pitch, slot: this.slot };
  }
}
