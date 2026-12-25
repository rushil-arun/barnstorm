// Every rule here exists because of a mistake that happened in this repo, or guards latency, fairness or security.
// Messages say what to do instead. test/lint.test.ts proves that each one fires. See the rule table in CLAUDE.md.
import tseslint from 'typescript-eslint';

const call = (object, property) => `CallExpression[callee.object.name='${object}'][callee.property.name='${property}']`;
const ban = {
  random: {
    selector: "MemberExpression[object.name='Math'][property.name='random']", // also when passed as a function
    message: 'Not reproducible. Use rng(seed) from shared/math.ts; server code receives its `rand` from the Room.',
  },
  clock: {
    selector: `${call('Date', 'now')}, ${call('performance', 'now')}, NewExpression[callee.name='Date']`,
    message: 'The simulation only knows ticks. Pass in the tick, or use DT from shared/constants.ts.',
  },
  json: {
    selector: call('JSON', 'parse'),
    message: 'Untyped data must enter through shared/parse.ts. Add or use a parse function there.',
  },
  html: {
    selector:
      "MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/], CallExpression[callee.object.name='document'][callee.property.name='write']",
    message: 'Player names reach the DOM. Build nodes with el()/svg() from client/ui/dom.ts and set textContent.',
  },
  timers: {
    selector:
      'CallExpression[callee.name=/^(setTimeout|setInterval)$/], CallExpression[callee.property.name=/^(setTimeout|setInterval)$/]',
    message: 'Loose timers outlive the match that made them. Use a Timers instance (client/timers.ts) and dispose it.',
  },
  raf: {
    selector:
      'CallExpression[callee.name=/^request(AnimationFrame|IdleCallback)$/], CallExpression[callee.property.name=/^request(AnimationFrame|IdleCallback)$/]',
    message: 'client/main.ts owns the only frame loop. Do per-frame work in your update(dt)/render(dt).',
  },
  skippedTest: {
    selector:
      'CallExpression[callee.property.name=/^(only|skip|todo|skipIf|runIf)$/][callee.object.name=/^(it|test|describe)$/]',
    message: 'A skipped test protects nothing. Fix it, or delete it if the behaviour is gone.',
  },
  sleepInTest: {
    selector: 'CallExpression[callee.name=/^(setTimeout|setInterval)$/]',
    message: 'Fixed sleeps make tests flaky. Step the simulation by ticks instead.',
  },
};
const syntax = (...keys) => ({ 'no-restricted-syntax': ['error', ...keys.map(k => ban[k])] });
const oneStep = {
  regex: '(movement|combat)\\.ts$',
  importNames: ['stepMove', 'stepArms'],
  message: 'Client and server must step players identically. Call stepPlayer from shared/player.ts.',
};
const imports = (...patterns) => ({ 'no-restricted-imports': ['error', { patterns: [oneStep, ...patterns] }] });
const never = (regex, message) => ({ regex, message });
const browserLibs = never('^(three|postprocessing|n8ao)', 'Rendering belongs in client/.');
const otherSide = side => never(`/${side}/`, `Nothing here may import ${side}/. Put common code in shared/.`);

export default tseslint.config(
  { ignores: ['dist', 'public', 'assets-src', 'node_modules'] },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.base],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-debugger': 'error',
      'prefer-const': ['error', { destructuring: 'all' }],
      eqeqeq: 'error',
    },
  },
  {
    files: ['shared/**/*.ts'],
    rules: {
      ...syntax('random', 'clock', 'json', 'timers', 'raf'),
      ...imports(
        browserLibs,
        otherSide('client'),
        otherSide('server'),
        never('^(node:|@dimforge|ws$)', 'shared/ runs in the browser and on the server: no platform APIs.'),
      ),
      'no-restricted-globals': ['error', 'window', 'document', 'process', 'localStorage', 'fetch', 'crypto'],
    },
  },
  { files: ['shared/player.ts'], rules: { 'no-restricted-imports': 'off' } },
  { files: ['shared/parse.ts'], rules: syntax('random', 'clock', 'timers', 'raf') },
  {
    files: ['server/**/*.ts'],
    rules: { ...syntax('random', 'json', 'html'), ...imports(browserLibs, otherSide('client')) },
  },
  { files: ['server/{sim,bots,physics,structure}.ts'], rules: syntax('random', 'clock', 'json', 'timers') },
  {
    files: ['client/**/*.ts'],
    rules: {
      ...syntax('json', 'html', 'timers', 'raf'),
      ...imports(otherSide('server'), never('^@dimforge', 'Physics runs on the server; clients only render poses.')),
    },
  },
  { files: ['client/timers.ts'], rules: syntax('json', 'html', 'raf') },
  { files: ['client/main.ts'], rules: syntax('json', 'html', 'timers') },
  { files: ['client/env/**/*.ts'], rules: imports(otherSide('server'), otherSide('actors'), otherSide('ui')) },
  { files: ['client/actors/**/*.ts'], rules: imports(otherSide('server'), otherSide('env'), otherSide('ui')) },
  {
    files: ['client/ui/**/*.ts'],
    rules: imports(browserLibs, otherSide('server'), otherSide('env'), otherSide('actors')),
  },
  { files: ['client/dev/**/*.ts'], rules: { ...syntax('json', 'html') } },
  {
    files: ['test/**/*.ts'],
    rules: { ...syntax('random', 'skippedTest', 'sleepInTest'), 'no-restricted-imports': 'off' },
  },
);
