/** Proof that every enforced rule fails on the mistake it exists for. A rule without a case here is not enforced. */
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { LIMITS, problems, type RepoFile } from '../tools/check-repo.ts';

const eslint = new ESLint();
/** Lints `code` as if it were the contents of an existing file, and returns the messages. */
const lint = async (as: string, code: string) =>
  (await eslint.lintText(code, { filePath: as }))
    .flatMap(r => r.messages.map(m => `${m.ruleId}: ${m.message}`))
    .join('\n');

const MISTAKES: [what: string, file: string, code: string, expected: string][] = [
  [
    'client copying the server step (countdown and throw cooldown had already drifted)',
    'client/game.ts',
    "import { stepMove } from '../shared/movement.ts';\nexport const f = stepMove;",
    'Call stepPlayer',
  ],
  [
    'server stepping arms on its own',
    'server/sim.ts',
    "import { stepArms } from '../shared/combat.ts';\nexport const f = stepArms;",
    'Call stepPlayer',
  ],
  [
    'bots using unseeded randomness (22 cases)',
    'server/bots.ts',
    'export const x = Math.random();',
    'Not reproducible',
  ],
  [
    'Math.random handed to a function, which the call-only rule missed',
    'server/bots.ts',
    'export const r: () => number = Math.random;',
    'Not reproducible',
  ],
  [
    'a random-walk test that could not be replayed',
    'test/shared.test.ts',
    'export const x = Math.random();',
    'Not reproducible',
  ],
  ['wall clock inside the simulation', 'server/sim.ts', 'export const x = Date.now();', 'only knows ticks'],
  ['wall clock in shared code', 'shared/movement.ts', 'export const x = performance.now();', 'only knows ticks'],
  [
    'bomb beeps that kept playing after the match ended',
    'client/game.ts',
    'setTimeout(() => {}, 500);',
    'Timers instance',
  ],
  ['the same through window', 'client/net.ts', 'window.setInterval(() => {}, 1000);', 'Timers instance'],
  ['a second frame loop', 'client/ui/index.ts', 'requestAnimationFrame(() => {});', 'only frame loop'],
  [
    'untyped message parsing',
    'client/net.ts',
    "export const m = JSON.parse('{}') as { t: string };",
    'shared/parse.ts',
  ],
  [
    'untrusted message parsing',
    'server/room.ts',
    "export const m = JSON.parse('{}') as { t: string };",
    'shared/parse.ts',
  ],
  ['markup built from strings', 'client/ui/dom.ts', "document.body.innerHTML = '<b>x</b>';", 'textContent'],
  [
    'shared code reaching into the DOM',
    'shared/world.ts',
    'export const w = window.innerWidth;',
    'no-restricted-globals',
  ],
  [
    'shared code importing a renderer',
    'shared/math.ts',
    "import { Vector3 } from 'three';\nexport const v = new Vector3();",
    'Rendering belongs',
  ],
  [
    'client importing the server',
    'client/game.ts',
    "import { Sim } from '../server/sim.ts';\nexport const s = Sim;",
    'may import server/',
  ],
  [
    'client running its own physics',
    'client/game.ts',
    "import R from '@dimforge/rapier3d-compat';\nexport const r = R;",
    'Physics runs on the server',
  ],
  [
    'actors reaching into env internals',
    'client/actors/index.ts',
    "import { createEnvironment } from '../env/index.ts';\nexport const e = createEnvironment;",
    'may import env/',
  ],
  [
    'HUD importing three.js',
    'client/ui/index.ts',
    "import { Vector3 } from 'three';\nexport const v = new Vector3();",
    'Rendering belongs',
  ],
  [
    'a message type silently ignored',
    'client/game.ts',
    "export function f(t: 'a' | 'b') { switch (t) { case 'a': return 1; } return 0; }",
    'not exhaustive',
  ],
  ['a lost promise', 'client/main.ts', 'const f = async () => {};\nf();', 'no-floating-promises'],
  [
    'an async click handler',
    'client/ui/index.ts',
    "document.body.addEventListener('click', async () => {});",
    'no-misused-promises',
  ],
  ['escaping the type system', 'server/room.ts', 'export const x = {} as any;', 'no-explicit-any'],
  ['silencing the compiler', 'server/room.ts', "// @ts-ignore\nexport const x: number = 'a';", 'ban-ts-comment'],
  [
    'skipping a failing test',
    'test/server.test.ts',
    "import { it } from 'vitest';\nit.skip('x', () => {});",
    'skipped test',
  ],
  ['sleeping in a test', 'test/server.test.ts', 'setTimeout(() => {}, 50);', 'flaky'],
];
describe('lint rules catch the mistakes they were written for', () => {
  for (const [what, file, code, expected] of MISTAKES)
    it(what, async () => expect(await lint(file, code)).toContain(expected), 20_000);
  it(
    'leaves good code alone',
    async () => expect(await lint('shared/math.ts', 'export const half = (x: number): number => x / 2;\n')).toBe(''),
    20_000,
  );
});
describe('repo guard', () => {
  const file = (path: string, text: string | null = '', bytes = 10): RepoFile => ({ path, text, bytes });
  const BAD: [string, RepoFile, string][] = [
    ['the Mixamo character', file('public/assets/model/soldier.glb', null), 'licence'],
    ['raw art', file('assets-src/tex/a.jpg', null), 'stay out of git'],
    ['server addresses', file('deploy/state.json'), 'credentials or server addresses'],
    ['an AWS key', file('deploy/x.sh', 'AKIA' + 'ABCDEFGHIJKLMNOP'), 'AWS access key'],
    ['an instance id', file('README.md', 'i-0' + '0123456789abcdef'), 'EC2 instance id'],
    ['a private key', file('a.txt', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'), 'private key'],
    ['an uncompressed model', file('public/assets/a.glb', null, 20 * 1024 * 1024), 'over 12 MB'],
    ['a rule switched off', file('client/a.ts', '/* eslint-disable */'), 'Fix the root cause'],
  ];
  for (const [what, f, expected] of BAD)
    it(`blocks ${what}`, () => expect(problems([f]).join('\n')).toContain(expected));
  it('caps the total download', () => {
    const art = Array.from({ length: 7 }, (_, i) => file(`public/${i}.glb`, null, 10 * 1024 * 1024));
    expect(problems(art).join('\n')).toContain(`limit ${LIMITS.assetsMB}`);
  });
  it('accepts a normal file', () => expect(problems([file('client/a.ts', 'export {};')])).toEqual([]));
});
