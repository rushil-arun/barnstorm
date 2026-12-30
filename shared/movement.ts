/** Player movement. Pure function of (state, input, world): the server is authoritative, the client predicts and replays. */
import { type V3, clamp, dist, dot, lerp3, sub, norm, len } from './math.ts';
import { DT, PLAYER_R, STAND_H, CROUCH_H, EYE_BELOW_TOP } from './constants.ts';
import { underfoot } from './props.ts';
import { World, sphereBox } from './world.ts';
export const B = {
  FWD: 1,
  BACK: 2,
  LEFT: 4,
  RIGHT: 8,
  JUMP: 16,
  CROUCH: 32,
  SPRINT: 64,
  FIRE: 128,
  ADS: 256,
  RELOAD: 512,
  USE: 1024,
  PLACE: 2048,
  KICK: 4096,
  DROP: 8192,
} as const;
export interface Input {
  seq: number;
  buttons: number;
  yaw: number;
  pitch: number;
  slot: number;
} // slot: weapon index 0..4
export interface MoveState {
  p: V3;
  v: V3; // p = feet
  h: number; // current capsule height
  grounded: boolean;
  coyote: number;
  slide: number;
  slideCd: number;
  zip: number;
  zipT: number;
  zipDir: number; // zip = -1 when off the line, zipT in metres from a
  climbing: boolean;
  prev: number; // prev = last buttons, for edge detection
}
export const newMove = (p: V3): MoveState => ({
  p: [...p],
  v: [0, 0, 0],
  h: STAND_H,
  grounded: true,
  coyote: 0,
  slide: 0,
  slideCd: 0,
  zip: -1,
  zipT: 0,
  zipDir: 1,
  climbing: false,
  prev: 0,
});
export const cloneMove = (s: MoveState): MoveState => ({ ...s, p: [...s.p], v: [...s.v] });
export const eyePos = (s: { p: V3; h: number }): V3 => [s.p[0], s.p[1] + s.h - EYE_BELOW_TOP, s.p[2]];
export interface StepFx {
  jumped: boolean;
  landed: number;
  touched: number[];
  zipOn: boolean;
  zipOff: boolean;
  slid: boolean;
} // touched = prop ids bumped
const WALK = 5.0,
  SPRINT = 7.4,
  CROUCH = 2.7,
  ADS = 3.2,
  JUMP = 6.4,
  GRAV = 18,
  ACC = 70,
  AIR_ACC = 18,
  FRICTION = 11,
  ZIP_SPEED = 15,
  ZIP_HANG = 2.05;
const out = [0, 0, 0, 0];
/** Resolve capsule overlap. Returns the best upward-facing contact normal y. */
function collide(w: World, s: MoveState, fx: StepFx): number {
  let up = 0;
  const r = PLAYER_R,
    mid = s.h / 2;
  const boxes: Parameters<Parameters<World['near']>[2]>[0][] = [];
  w.near([s.p[0], s.p[1] + mid, s.p[2]], mid + 0.3, b => {
    if (b.prop < 0 || !underfoot(b.h)) boxes.push(b);
  });
  for (let it = 0; it < 4; it++) {
    let moved = false;
    for (const b of boxes)
      for (let k = 0; k < 4; k++) {
        const y = k === 3 ? s.h - r : r + ((s.h - 2 * r) * k) / 3;
        if (!sphereBox([s.p[0], s.p[1] + y, s.p[2]], r, b, out) || out[3] < 1e-5) continue;
        let nx = out[0],
          ny = out[1],
          nz = out[2],
          d = out[3];
        if (ny > 0.55) {
          // walkable: resolve straight up so slopes don't slide you
          d = d / ny;
          nx = nz = 0;
          if (ny > up) up = ny;
          ny = 1;
        } else if (ny > -0.5 && ny < 0.55 && k < 3) {
          const l = Math.hypot(nx, nz) || 1;
          d = Math.min(d / l, 0.2);
          nx /= l;
          nz /= l;
          ny = 0;
        }
        s.p[0] += nx * d;
        s.p[1] += ny * d;
        s.p[2] += nz * d;
        moved = true;
        const vn = s.v[0] * nx + s.v[1] * ny + s.v[2] * nz;
        if (vn < 0) {
          s.v[0] -= nx * vn;
          s.v[1] -= ny * vn;
          s.v[2] -= nz * vn;
        }
        if (b.prop >= 0 && ny < 0.5 && !fx.touched.includes(b.prop)) fx.touched.push(b.prop);
      }
    if (!moved) break;
  }
  const ground = w.floor(s.p[0], s.p[2]);
  if (s.p[1] < ground) {
    s.p[1] = ground;
    if (s.v[1] < 0) s.v[1] = 0;
    up = 1;
  }
  return up;
}
function blocked(w: World, p: V3, h: number, y0 = PLAYER_R): boolean {
  let hit = false;
  w.near([p[0], p[1] + h / 2, p[2]], h / 2 + 0.3, b => {
    if (!hit && !(b.prop >= 0 && underfoot(b.h)))
      for (let k = 0; k < 4; k++)
        if (sphereBox([p[0], p[1] + y0 + ((h - y0 - PLAYER_R) * k) / 3, p[2]], PLAYER_R - 0.02, b, out)) {
          hit = true;
          break;
        }
  });
  return hit;
}
/** `heavy` slows the player while carrying (0..1). */
export function stepMove(s: MoveState, inp: Input, w: World, heavy = 0): StepFx {
  const fx: StepFx = { jumped: false, landed: 0, touched: [], zipOn: false, zipOff: false, slid: false };
  const b = inp.buttons,
    down = b & ~s.prev;
  s.prev = b;
  if (s.zip >= 0) {
    // ---- riding
    const z = w.zips[s.zip],
      L = dist(z.a, z.b);
    s.zipT = clamp(s.zipT + s.zipDir * ZIP_SPEED * DT, 0, L);
    const c = lerp3(z.a, z.b, s.zipT / L),
      dir = norm(sub(z.b, z.a)),
      np: V3 = [c[0], c[1] - ZIP_HANG, c[2]];
    s.v = [dir[0] * ZIP_SPEED * s.zipDir, dir[1] * ZIP_SPEED * s.zipDir, dir[2] * ZIP_SPEED * s.zipDir];
    s.p = np;
    s.grounded = false;
    const end = s.zipDir > 0 ? s.zipT >= L - 0.6 : s.zipT <= 0.6;
    if (end || down & (B.JUMP | B.USE)) {
      s.zip = -1;
      fx.zipOff = true;
      s.v = end ? [s.v[0] * 0.3, 1, s.v[2] * 0.3] : [s.v[0] * 0.8, 3, s.v[2] * 0.8];
      if (end) collide(w, s, fx);
    }
    return fx;
  }
  if (down & B.USE) {
    const z = zipNear(w, s);
    if (z) {
      s.zip = z.id;
      s.zipT = z.t;
      s.zipDir = z.dir;
      s.climbing = false;
      s.slide = 0;
      fx.zipOn = true;
      return fx;
    }
  }
  // ---- wish direction
  const f = (b & B.FWD ? 1 : 0) - (b & B.BACK ? 1 : 0),
    r = (b & B.RIGHT ? 1 : 0) - (b & B.LEFT ? 1 : 0);
  const sy = Math.sin(inp.yaw),
    cy = Math.cos(inp.yaw);
  let wx = -sy * f + cy * r,
    wz = -cy * f - sy * r;
  const wl = Math.hypot(wx, wz);
  if (wl > 0) {
    wx /= wl;
    wz /= wl;
  }
  // ---- ladders (fixed ones and carried ladders that have been stood up)
  const lad = climbAt(w, s);
  if (lad && !(down & B.JUMP)) {
    const into = -(wx * lad[0] + wz * lad[2]);
    if ((into > 0.3 && wl > 0) || (s.climbing && !s.grounded)) {
      s.climbing = true;
      const up = inp.pitch > -0.6 ? 1 : -1,
        vy = wl > 0 ? (into > 0 ? up : -up) * 3.6 : 0;
      s.v = [wx * 1.6, vy, wz * 1.6];
      s.p[0] += s.v[0] * DT;
      s.p[1] += vy * DT;
      s.p[2] += s.v[2] * DT;
      s.grounded = collide(w, s, fx) > 0.55 && vy <= 0;
      if (s.grounded) s.climbing = false;
      return fx;
    }
  }
  if (s.climbing) {
    s.climbing = false;
    if (down & B.JUMP && lad) {
      s.v = [lad[0] * 4, 3.5, lad[2] * 4];
    } else if (s.v[1] > 0) s.v[1] = 3.2;
  }
  // ---- stance and slide
  s.slideCd = Math.max(0, s.slideCd - DT);
  const speed = Math.hypot(s.v[0], s.v[2]),
    sprint = !!(b & B.SPRINT) && f > 0 && !(b & B.ADS) && heavy < 0.6;
  if (down & B.CROUCH && s.grounded && speed > 5.6 && s.slideCd === 0) {
    s.slide = 0.7;
    s.slideCd = 1.2;
    const k = 9.6 / speed;
    s.v[0] *= k;
    s.v[2] *= k;
    fx.slid = true;
  }
  if (!(b & B.CROUCH)) s.slide = 0;
  s.slide = Math.max(0, s.slide - DT);
  const want = b & B.CROUCH ? CROUCH_H : STAND_H;
  if (want < s.h) s.h = Math.max(want, s.h - 6 * DT);
  else if (want > s.h) {
    const nh = Math.min(want, s.h + 6 * DT);
    if (!blocked(w, [s.p[0], s.p[1] + 0.03, s.p[2]], nh)) s.h = nh;
  }
  const max = (s.h < 1.5 ? CROUCH : b & B.ADS ? ADS : sprint ? SPRINT : WALK) * (1 - 0.4 * heavy);
  if (s.grounded) {
    if (s.slide > 0) {
      const k = Math.max(0, 1 - 1.1 * DT);
      s.v[0] *= k;
      s.v[2] *= k;
    } else {
      const k = Math.max(0, 1 - FRICTION * DT);
      s.v[0] *= k;
      s.v[2] *= k;
      const cur = s.v[0] * wx + s.v[2] * wz,
        a = clamp(max - cur, 0, (ACC + FRICTION * max) * DT);
      s.v[0] += wx * a;
      s.v[2] += wz * a;
    }
  } else {
    const cur = s.v[0] * wx + s.v[2] * wz,
      a = clamp(Math.min(max, 5.5) - cur, 0, AIR_ACC * DT);
    s.v[0] += wx * a;
    s.v[2] += wz * a;
  }
  s.coyote = s.grounded ? 0.09 : Math.max(0, s.coyote - DT);
  if (down & B.JUMP && s.coyote > 0) {
    s.v[1] = JUMP * (1 - 0.15 * heavy);
    s.grounded = false;
    s.coyote = 0;
    s.slide = 0;
    fx.jumped = true;
  }
  const wasGrounded = s.grounded,
    vy0 = s.v[1];
  s.v[1] = Math.max(s.v[1] - GRAV * DT, -40);
  // ---- integrate in short substeps so thin planks are never skipped
  const n = Math.max(1, Math.ceil((len(s.v) * DT) / 0.12)),
    h = DT / n,
    start: V3 = [...s.p],
    v0: V3 = [...s.v];
  let up = 0;
  const go = () => {
    up = 0;
    for (let i = 0; i < n; i++) {
      s.p[0] += s.v[0] * h;
      s.p[1] += s.v[1] * h;
      s.p[2] += s.v[2] * h;
      up = Math.max(up, collide(w, s, fx));
    }
  };
  go();
  // ---- step up small ledges
  const wantD = Math.hypot(v0[0], v0[2]) * DT,
    gotD = Math.hypot(s.p[0] - start[0], s.p[2] - start[2]);
  if (wasGrounded && !fx.jumped && wantD > 0.01 && gotD < wantD * 0.7) {
    const flat: V3 = [...s.p],
      fv: V3 = [...s.v],
      lift: V3 = [start[0] + v0[0] * DT, start[1] + 0.42, start[2] + v0[2] * DT];
    const ahead = 0.12 / wantD;
    lift[0] += v0[0] * DT * ahead;
    lift[2] += v0[2] * DT * ahead;
    if (!blocked(w, lift, s.h)) {
      s.p = [start[0] + v0[0] * DT, start[1] + 0.42, start[2] + v0[2] * DT];
      s.v = [v0[0], 0, v0[2]];
      for (let i = 0; i < 5; i++) {
        s.p[1] -= 0.09;
        up = collide(w, s, fx);
        if (up > 0.55) break;
      }
      if (up <= 0.55 || s.p[1] < start[1] - 0.02) {
        s.p = flat;
        s.v = fv;
        up = flat[1] <= w.floor(flat[0], flat[2]) + 0.001 ? 1 : 0.6;
      }
    }
  }
  // ---- stick to slopes going down
  if (wasGrounded && !fx.jumped && up <= 0.55 && s.v[1] <= 0) {
    const keep: V3 = [...s.p],
      kv: V3 = [...s.v];
    s.p[1] -= 0.16;
    const u = collide(w, s, fx);
    if (u > 0.55) {
      up = u;
      s.v[1] = 0;
    } else {
      s.p = keep;
      s.v = kv;
    }
  }
  s.grounded = up > 0.55 && s.v[1] <= 0.01;
  if (s.grounded && !wasGrounded) fx.landed = -vy0;
  if (s.grounded) s.v[1] = 0;
  return fx;
}
export function zipNear(w: World, s: MoveState): { id: number; t: number; dir: number } | null {
  const c: V3 = [s.p[0], s.p[1] + ZIP_HANG, s.p[2]];
  for (const z of w.zips) {
    const ab = sub(z.b, z.a),
      L = len(ab),
      t = clamp(dot(sub(c, z.a), ab) / L, 0, L);
    if (dist(c, lerp3(z.a, z.b, t / L)) < 1.7)
      return { id: z.id, t: clamp(t, 0.7, L - 0.7), dir: t > L * 0.85 ? -1 : 1 };
  }
  return null;
}
function climbAt(w: World, s: MoveState): V3 | null {
  const y = s.p[1] + 0.3;
  for (const c of w.climbs)
    if (
      Math.abs(s.p[0] - c.p[0]) < c.h[0] + 0.2 &&
      Math.abs(s.p[2] - c.p[2]) < c.h[2] + 0.2 &&
      Math.abs(y - c.p[1]) < c.h[1]
    )
      return c.n;
  for (const b of w.props.values()) {
    // any long upright prop (a ladder) is climbable
    if (b.h[1] < 1.5 || b.ay[1] < 0.8) continue;
    const top = b.p[1] + b.h[1] * b.ay[1];
    if (y > top + 0.35) continue;
    const k = (y - b.p[1]) / b.ay[1],
      cx = b.p[0] + b.ay[0] * k,
      cz = b.p[2] + b.ay[2] * k,
      dx = s.p[0] - cx,
      dz = s.p[2] - cz;
    if (Math.hypot(dx, dz) < 0.75) {
      const sgn = dx * b.az[0] + dz * b.az[2] >= 0 ? 1 : -1;
      const l = Math.hypot(b.az[0], b.az[2]) || 1;
      return [(b.az[0] / l) * sgn, 0, (b.az[2] / l) * sgn];
    }
  }
  return null;
}
