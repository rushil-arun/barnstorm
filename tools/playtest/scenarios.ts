/**
 * What must work in the running game, played through the real client, network and server.
 * Add a scenario here with every change a player can notice; a fixed bug gets one that failed before the fix.
 */
import type { Driver } from '../../client/dev/drive.ts';
import type { Game } from '../../client/game.ts';
import type { Net } from '../../client/net.ts';
import type { Environment } from '../../client/api.ts';
import type { Controls } from '../../client/input.ts';
import type { V3 } from '../../shared/math.ts';
import type { Mode } from '../../shared/protocol.ts';

/** The test hook that client/main.ts installs in development builds. */
export interface Hook {
  readonly game: Game | null;
  readonly net: Net | null;
  readonly env: Environment;
  readonly ctl: Controls;
  readonly drive: Driver;
}
declare global {
  interface Window {
    __bs: Hook;
  }
}
export interface Play {
  /** Runs `fn` inside the page. It cannot see variables from outside: pass them as `arg`. */
  run<A, T>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  /** Fails the scenario unless `ok`. `detail` is printed either way, so passing runs can be compared. */
  check(what: string, ok: boolean, detail: unknown): void;
  /** Saves a picture, with the HUD. Look at it: no check can see a floating object or a hand through a wall. */
  shot(name: string): Promise<void>;
  /** A real key press, as opposed to the scripted buttons of `drive`. */
  key(code: string, ms: number): Promise<void>;
}
export interface Scenario {
  name: string;
  mode: 'sandbox' | Mode; // sandbox = opponent stands still; a number = practice against bots
  /** Rejected predictions this scenario may cause. Shoving loose props costs a few; anything else should cost none. */
  corrections: number;
  play(t: Play): Promise<void>;
}

const far = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Walks up to the prop of this kind nearest to a point, and looks at it. Returns its id and position. */
const approach = (t: Play, kind: string, near: [number, number], stand: [number, number]) =>
  t.run(
    async ({ kind, near, stand }) => {
      const { drive, game } = window.__bs;
      await drive.go([stand], 0.3);
      const id = drive.nearest(kind, near),
        p = drive.prop(id);
      if (!p || !game) throw new Error(`no ${kind} near ${near.join(',')}`);
      drive.aim(p);
      await drive.wait(100);
      return { id, p };
    },
    { kind, near, stand },
  );
const pickUp = (t: Play) =>
  t.run(async () => {
    const { drive } = window.__bs;
    await drive.press(drive.B.USE);
    await drive.until(() => window.__bs.game?.held !== null, 1500, 'something in the hands');
    return window.__bs.game?.held ?? null;
  }, null);
const settle = (t: Play, id: number, ms: number) =>
  t.run(
    async ({ id, ms }) => {
      await window.__bs.drive.wait(ms);
      return window.__bs.drive.prop(id);
    },
    { id, ms },
  );

export const SCENARIOS: Scenario[] = [
  {
    name: 'join and keys',
    mode: 'sandbox',
    corrections: 0,
    async play(t) {
      // Every match starts on TCP and moves to UDP once that link opens, which takes seconds on a slow machine.
      const link = await t.run(async () => {
        const { drive, net } = window.__bs;
        for (let i = 0; i < 100 && net?.transport !== 'UDP'; i++) await drive.wait(100);
        return net?.transport ?? 'none';
      }, null);
      t.check('plays over UDP', link === 'UDP', link);
      await t.shot('spawn');
      const at = () => t.run((): V3 => [...window.__bs.game!.move.p], null);
      const from = await at();
      await t.key('KeyW', 700);
      const to = await at();
      t.check('W walks', far(from, to) > 2, far(from, to));
      // Waits for the state rather than a fixed time, because a slow machine runs behind. Unit tests cover the speed.
      const reaches = (height: number, aim: number) =>
        t.run(
          async want => {
            const { drive, game } = window.__bs;
            const now = () => ({ height: game!.move.h, aim: game!.arms.ads });
            const same = () => Math.abs(now().height - want.height) < 0.01 && now().aim === want.aim;
            for (let i = 0; i < 60 && !same(); i++) await drive.wait(50);
            await drive.wait(200);
            return { ...now(), ok: same() };
          },
          { height, aim },
        );
      await t.key('KeyQ', 60);
      const low = await reaches(1.15, 0);
      t.check('Q crouches without being held', low.ok, low);
      await t.key('KeyQ', 60);
      const tall = await reaches(1.8, 0);
      t.check('Q again stands up', tall.ok, tall);
      const key = t.key('ShiftLeft', 15_000);
      const aiming = await reaches(1.8, 1);
      await t.shot('scope');
      await key;
      t.check('Shift opens the scope while held', aiming.ok, aiming);
      const hip = await reaches(1.8, 0);
      t.check('letting go closes it', hip.ok, hip);
      // Made by hand, because a Mac sends half of what Playwright would: one event per press of Caps Lock.
      const caps = (type: 'keydown' | 'keyup') =>
        t.run(type => void dispatchEvent(new KeyboardEvent(type, { code: 'CapsLock' })), type);
      // Back and forth, so that there is room to run.
      const topSpeed = async (code: string) => {
        const walk = t.key(code, 1500);
        const top = await t.run(async () => {
          const { drive, game } = window.__bs;
          let top = 0;
          for (let i = 0; i < 28; i++) {
            await drive.wait(50);
            top = Math.max(top, Math.hypot(game!.move.v[0], game!.move.v[2]));
          }
          return top;
        }, null);
        await walk;
        return top;
      };
      const turn = () => t.run(() => void (window.__bs.ctl.yaw += Math.PI), null);
      await turn();
      await caps('keydown');
      const fast = await topSpeed('KeyW');
      t.check('Caps Lock on a Mac sprints', fast > 6.5, fast);
      await turn();
      await caps('keyup');
      const slow = await topSpeed('KeyW');
      t.check('Caps Lock again goes back to walking', slow > 2 && slow < 6, slow);
      await t.key('Digit2', 60);
      await t.run(() => window.__bs.drive.wait(700), null);
      const slot = await t.run(() => window.__bs.game!.arms.slot, null);
      t.check('2 draws the second weapon', slot === 1, slot);
      await t.shot('second-weapon');
    },
  },
  {
    name: 'shoot and reload',
    mode: 'sandbox',
    corrections: 2,
    async play(t) {
      const r = await t.run(async () => {
        const { drive, game } = window.__bs;
        if (!game) throw new Error('no match');
        await drive.go([[-31, 8]]);
        const mag = game.arms.ammo[0];
        for (let i = 0; i < 3; i++) await drive.press(drive.B.FIRE, 40);
        await drive.wait(300);
        const left = game.arms.ammo[0];
        await drive.press(drive.B.RELOAD);
        await drive.wait(2500);
        return { mag, left, after: game.arms.ammo[0] };
      }, null);
      for (const [key, name] of [
        ['Digit2', 'shotgun'],
        ['Digit3', 'pistol'],
        ['Digit6', 'smg'],
      ] as const) {
        await t.key(key, 60);
        await t.run(async () => {
          const { drive } = window.__bs;
          drive.aim([-24, 1.2, 6]);
          await drive.wait(500);
          drive.hold(drive.B.ADS);
          await drive.wait(400);
        }, null);
        await t.shot(`aiming-${name}`);
        await t.run(() => window.__bs.drive.hold(0), null);
      }
      const burst = await t.run(async () => {
        const { drive, game } = window.__bs;
        const before = game!.arms.ammo[5];
        await drive.press(drive.B.FIRE, 1000);
        return before - game!.arms.ammo[5];
      }, null);
      t.check('6 fires at least 11 rounds a second while held', burst >= 11, burst);
      t.check('shots use ammunition', r.left < r.mag, r);
      t.check('reloading fills the magazine', r.after === r.mag, r);
    },
  },
  {
    name: 'carry and throw',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      const hay = await approach(t, 'hay', [-26, 14.3], [-26, 16.2]);
      const held = await pickUp(t);
      t.check('picks up the hay bale', held === 'hay', held);
      await t.shot('carrying-hay');
      await t.run(async () => {
        const { drive } = window.__bs;
        drive.aim([-33, 2, 16]);
        await drive.wait(100);
        await drive.press(drive.B.FIRE);
      }, null);
      const p = await settle(t, hay.id, 1800);
      t.check('a throw carries it over 2 m', !!p && far(p, hay.p) > 2, p);
      await t.shot('thrown-hay');
    },
  },
  {
    name: 'set down',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      const hay = await approach(t, 'hay', [-26, 14.3], [-26, 16.2]);
      const hint = await t.run(() => document.querySelector('.prompt.on')?.textContent ?? null, null);
      t.check('the hint names E', hint === 'EPick up hay bale', hint);
      await pickUp(t);
      const near = await t.run(async id => {
        const { drive, game } = window.__bs;
        if (!game) throw new Error('no match');
        drive.aim([-29, 0.6, 16.2]);
        await drive.wait(100);
        await drive.press(drive.B.PLACE);
        await drive.until(() => game.held === null, 1500, 'empty hands');
        await drive.wait(200);
        const me = game.move.p,
          p = drive.prop(id);
        if (!p) throw new Error('the bale is gone');
        drive.aim(p);
        return { p, reach: Math.hypot(p[0] - me[0], p[2] - me[2]) };
      }, hay.id);
      const end = await settle(t, hay.id, 1200);
      t.check('F sets the bale down on the ground in front', near.p[1] < 0.31 && near.reach < 1.7, near);
      t.check('and it stays there', !!end && far(end, near.p) < 0.03, end);
      await t.shot('set-down-hay');
    },
  },
  {
    name: 'eat and restock',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      const tin = await t.run(() => window.__bs.drive.nearest('ammo', [-12.7, -8]), null);
      t.check('ammo tins lie around', tin >= 0, tin);
      // A grenade of our own, thrown a few steps away, is the quickest way to need food.
      await approach(t, 'apple', [-24, -10], [-24, -8.2]);
      await t.shot('apples-on-a-crate');
      const hurt = await t.run(async () => {
        const { drive, game } = window.__bs;
        if (!game) throw new Error('no match');
        await drive.go([[-24, -3]]);
        window.__bs.ctl.slot = 4;
        await drive.wait(500);
        window.__bs.ctl.pitch = -1.1;
        window.__bs.ctl.yaw = Math.PI;
        await drive.press(drive.B.FIRE);
        await drive.wait(3200);
        return game.hp;
      }, null);
      t.check('a grenade nearby hurts but does not kill', hurt > 0 && hurt < 90, hurt);
      await approach(t, 'apple', [-24, -10], [-24, -8.2]);
      const kind = await pickUp(t);
      t.check('picks up an apple', kind === 'apple', kind);
      await t.shot('apple-in-hand');
      await t.key('KeyR', 60);
      await t.run(() => window.__bs.drive.wait(500), null);
      await t.shot('eating');
      const after = await t.run(async () => {
        const { drive, game } = window.__bs;
        for (let i = 0; i < 100 && game!.held; i++) await drive.wait(50);
        await drive.wait(200);
        return { hp: window.__bs.game!.hp, held: window.__bs.game!.held };
      }, null);
      t.check('R eats it and heals 20', after.held === null && after.hp === Math.min(100, hurt + 20), after);
    },
  },
  {
    name: 'dig a foxhole',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      await approach(t, 'shovel', [-20, 17], [-21.6, 18.6]);
      await t.shot('shovel-on-a-box');
      const kind = await pickUp(t);
      t.check('picks up a shovel', kind === 'shovel', kind);
      await t.run(async () => {
        const { drive, ctl } = window.__bs;
        await drive.go([
          [-26, 19],
          [-31, 10],
        ]);
        ctl.yaw = 0;
        ctl.pitch = -0.75;
        await drive.wait(300);
      }, null);
      await t.shot('shovel-in-hand');
      await t.run(async () => {
        const { drive } = window.__bs;
        drive.hold(drive.B.RELOAD);
        await drive.wait(1330);
      }, null);
      await t.shot('digging');
      const hole = await t.run(async () => {
        const { drive, game } = window.__bs;
        await drive.until(() => (game?.world.holes[0]?.d ?? 0) >= 1, 6000, 'a full hole');
        drive.hold(0);
        await drive.wait(300);
        return { held: game!.held, holes: game!.world.holes };
      }, null);
      t.check('holding R digs one deep hole and keeps the shovel', hole.held === 'shovel' && hole.holes.length === 1, hole); // prettier-ignore
      await t.shot('foxhole');
      const inside = await t.run(
        async ([x, z]) => {
          const { drive, game, ctl } = window.__bs;
          await drive.press(drive.B.USE); // it falls into the hole, and we climb in after it
          await drive.go([[x, z]], 0.25);
          await drive.wait(500);
          const stand = game!.move.p[1];
          ctl.crouch = true;
          await drive.wait(600);
          ctl.pitch = 0.05;
          const { p, h } = game!.move,
            from: [number, number, number] = [p[0], 1.66, p[2] + 14],
            d: [number, number, number] = [0, p[1] + h - 0.2 - from[1], -14],
            l = Math.hypot(...d);
          const hit = game!.world.raycast(from, [0, d[1] / l, d[2] / l], l - 0.35, b => b.prop >= 0);
          return { stand, crouched: h, covered: hit !== null && hit.piece < 0 };
        },
        [hole.holes[0].x, hole.holes[0].z] as const,
      );
      t.check('standing in it is lower', inside.stand < -0.8, inside);
      t.check('crouching in it hides from someone 14 m away', inside.covered, inside);
      await t.shot('crouched-in-the-foxhole');
      const out = await t.run(async () => {
        const { drive, game, ctl } = window.__bs;
        ctl.crouch = false;
        await drive.go([[-27.5, 11]]);
        drive.aim([game!.world.holes[0].x, -0.3, game!.world.holes[0].z]);
        await drive.wait(200);
        return game!.move.p[1];
      }, null);
      t.check('walks out of it again', Math.abs(out) < 0.05, out);
      await t.shot('foxhole-from-outside');
    },
  },
  {
    name: 'dig up a stash',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      await approach(t, 'shovel', [-20, 17], [-21.6, 18.6]);
      await pickUp(t);
      const dig = (at: [number, number], stand: [number, number]) =>
        t.run(
          async ({ at, stand }) => {
            const { drive, game } = window.__bs;
            if (!game) throw new Error('no match');
            await drive.go(game.move.p[2] > 0 ? [[-27, 14], [-27, -14], stand] : [stand], 0.2);
            drive.aim([at[0], 0, at[1]]);
            await drive.wait(300);
            const hint = document.querySelector('.prompt.on')?.textContent ?? '';
            const n = game.world.props.size;
            return { hint, n };
          },
          { at, stand },
        );
      const before = await dig([-21, -25], [-21, -23.7]);
      t.check('the hint says that something is buried', before.hint.includes('buried here'), before);
      await t.shot('potato-bed');
      await t.run(async () => {
        const { drive } = window.__bs;
        await drive.go([[-19, -20]]);
        drive.aim([-22.5, 0, -25]);
        await drive.wait(300);
      }, null);
      await t.shot('potato-beds');
      await dig([-21, -25], [-21, -23.7]);
      const open = () =>
        t.run(async () => {
          const { drive, game } = window.__bs;
          drive.hold(drive.B.RELOAD);
          await drive.until(() => game!.world.holes.some(h => h.d >= 1), 8000, 'a full hole');
          drive.hold(0);
          await drive.wait(600);
          return game!.world.props.size;
        }, null);
      const after = await open();
      t.check('three potatoes come up', after === before.n + 3, { before: before.n, after });
      await t.shot('potatoes-in-the-hole');
      const kind = await t.run(async () => {
        const { drive, game, ctl } = window.__bs;
        ctl.yaw += Math.PI;
        await drive.press(drive.B.USE); // drops the shovel behind us
        await drive.wait(400);
        await drive.go([[-21, -24.4]], 0.25);
        drive.aim(drive.prop(drive.nearest('potato', [-21, -25]))!);
        await drive.wait(200);
        await drive.press(drive.B.USE);
        await drive.until(() => game!.held !== null, 1500, 'something in the hands');
        return game!.held;
      }, null);
      t.check('and can be picked up', kind === 'potato', kind);
      await t.run(() => window.__bs.drive.wait(500), null);
      await t.shot('potato-in-hand');
      await t.run(async () => {
        const { drive } = window.__bs;
        await drive.go([
          [-5, -24],
          [0.5, -24],
        ]);
        drive.aim([5, 0.2, -26.4]);
        await drive.wait(300);
      }, null);
      await t.shot('stake');
    },
  },
  {
    name: 'kick',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      const drum = await approach(t, 'barrel', [-24, 6], [-25.2, 6]);
      await t.run(() => window.__bs.drive.press(window.__bs.drive.B.KICK), null);
      const p = await settle(t, drum.id, 1500);
      t.check('a kick moves the drum over 1 m', !!p && far(p, drum.p) > 1, p && far(p, drum.p));
    },
  },
  {
    name: 'bomb the barn',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      await t.run(
        () =>
          window.__bs.drive.go([
            [-22, 19],
            [-1, 18],
            [-1, 6],
          ]),
        null,
      );
      await approach(t, 'bomb', [-1, 4.4], [-1, 5.8]);
      const held = await pickUp(t);
      t.check('picks up the bomb', held === 'bomb', held);
      const broken = await t.run(async () => {
        const { drive, game } = window.__bs;
        await drive.go([[-3, 6]]);
        drive.aim([-9, 1.5, 3]);
        await drive.wait(100);
        await drive.press(drive.B.FIRE);
        await drive.go([[0, 14]]);
        const count = () => [...game!.world.alive].filter(a => !a).length;
        await drive.until(() => count() > 0, 12000, 'the explosion');
        await drive.wait(2500);
        drive.aim([-9, 2, 3]);
        return count();
      }, null);
      t.check('over 100 pieces break', broken > 100, broken);
      await t.shot('bombed-barn');
    },
  },
  {
    name: 'silo and zip line',
    mode: 'sandbox',
    corrections: 3,
    async play(t) {
      const r = await t.run(async () => {
        const { drive, game } = window.__bs;
        const { B } = drive;
        if (!game) throw new Error('no match');
        await drive.go([
          [-22, 19],
          [-1, 18],
          [-1, 6],
          [1, -8],
          [-1, -14.6],
        ]);
        drive.aim([-1, 1.66, -19]);
        drive.hold(B.FWD);
        await drive.until(() => game.move.p[1] > 9.5, 12000, 'the top of the silo');
        await drive.wait(300);
        drive.hold(0);
        const top = game.move.p[1];
        await drive.go([[0.6, -17.2]], 0.35);
        await drive.press(B.USE);
        await drive.wait(300);
        return { top, zip: game.move.zip };
      }, null);
      t.check('climbs the silo', r.top > 9, r.top);
      t.check('grabs the zip line', r.zip === 0, r.zip);
      await t.shot('zip-line');
      const end = await t.run(async () => {
        const { drive, game } = window.__bs;
        await drive.until(() => game!.move.zip < 0 && game!.move.grounded, 12000, 'the landing');
        return game!.move.p[1];
      }, null);
      t.check('lands on the balcony', Math.abs(end - 3) < 0.4, end);
    },
  },
  {
    name: 'east field',
    mode: 'sandbox',
    corrections: 9,
    async play(t) {
      await t.run(async () => {
        const { drive } = window.__bs;
        await drive.go([
          [-22, 19],
          [-15, 19],
          [-6, 8],
          [5, 1],
          [9.6, 6],
          [25, 2],
          [33, -10.4],
        ]);
        drive.aim([48, 2, -9]);
        await drive.wait(300);
      }, null);
      await t.shot('gate-to-the-field');
      await t.run(async () => {
        const { drive } = window.__bs;
        await drive.go([
          [40, -10.2],
          [41, -17],
        ]);
        drive.aim([48, 2.5, -8]);
        await drive.wait(300);
      }, null);
      await t.shot('hay-barn');
      const up = await t.run(async () => {
        const { drive, game } = window.__bs;
        if (!game) throw new Error('no match');
        await drive.go([
          [46, -10.5],
          [49.6, -9],
        ]);
        drive.aim([49.6, 1.66, -2]);
        drive.hold(drive.B.FWD);
        await drive.until(() => game.move.p[1] > 2.9 && game.move.grounded, 6000, 'the loft');
        await drive.wait(150);
        drive.hold(0);
        return game.move.p;
      }, null);
      t.check('a ladder leads to the loft', up[1] > 2.9, up);
      const pie = await approach(t, 'pie', [50.6, -5.4], [50, -4.6]);
      await t.shot('pie-in-the-loft');
      const kind = await pickUp(t);
      t.check('there is a pie to find', kind === 'pie' && pie.id >= 0, kind);
      const zip = await t.run(async () => {
        const { drive, game } = window.__bs;
        drive.aim([51.5, 3.5, -7]); // drop it out of the way: walking over loose food costs corrections
        await drive.wait(150);
        await drive.press(drive.B.DROP);
        await drive.go([[48, -2.95]], 0.3);
        drive.aim([25, 2, 10]);
        await drive.wait(200);
        await drive.press(drive.B.USE);
        await drive.wait(500);
        return game!.move.zip;
      }, null);
      t.check('grabs the zip line', zip === 2, zip);
      await t.shot('zip-line-over-the-fence');
      const end = await t.run(async () => {
        const { drive, game } = window.__bs;
        await drive.until(() => game!.move.zip < 0 && game!.move.grounded, 12000, 'the landing');
        const at = [...game!.move.p];
        await drive.go([[22, 12.5]]);
        drive.aim([48, 2, -6]);
        await drive.wait(200);
        return at;
      }, null);
      t.check('lands back in the yard', end[0] < 28 && end[1] < 0.1, end);
      await t.shot('field-from-the-yard');
      await t.run(async () => {
        const { drive } = window.__bs;
        await drive.go([
          [35, 6.5],
          [41, 7.5],
          [41, 14],
          [41, 22],
          [45, 23],
        ]);
        drive.aim([50, 1, -10]);
        await drive.wait(300);
      }, null);
      await t.shot('field-from-the-south');
    },
  },
  {
    name: 'match against bots',
    mode: 2,
    corrections: 9,
    async play(t) {
      const r = await t.run(async () => {
        const { drive } = window.__bs;
        await drive.until(() => window.__bs.game !== null, 10000, 'the match');
        const game = window.__bs.game!;
        await drive.until(() => game.phase === 'live' && game.alive, 15000, 'a live round');
        const start = new Map(game.remote.map(p => [p.id, [...p.p]]));
        await drive.wait(6000);
        const moved = game.remote.map(p => {
          const s = start.get(p.id) ?? p.p;
          return Math.round(Math.hypot(p.p[0] - s[0], p.p[2] - s[2]));
        });
        return { players: game.roster.size, moved, level: game.botLevel };
      }, null);
      t.check('four players', r.players === 4, r.players);
      t.check('the bots are as hard as asked for', r.level === 'hard', r.level);
      t.check('every bot goes somewhere', r.moved.length >= 2 && r.moved.every(m => m > 3), r.moved);
    },
  },
];
