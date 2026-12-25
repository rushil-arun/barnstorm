/** Repo-level invariants no linter can see. Runs on the files git would commit. Exits 1 with what to do instead. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface RepoFile {
  path: string;
  bytes: number;
  text: string | null;
}
const MB = 1024 * 1024;
export const LIMITS = { fileMB: 12, assetsMB: 60, lintSuppressions: 0 };
const SECRETS: [RegExp, string][] = [
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bi-0[0-9a-f]{16}\b/, 'an EC2 instance id'],
  [/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,})/, 'a GitHub token'],
];
const FORBIDDEN: [RegExp, string][] = [
  [/soldier\.glb$/i, 'the Mixamo licence does not allow publishing it. `npm run assets` builds it locally.'],
  [/^(assets-src|dist|node_modules)\//, 'generated or downloaded files stay out of git.'],
  [/(^|\/)(\.env(\..*)?|.*\.pem|.*_ed25519|state\.json)$/, 'it holds credentials or server addresses.'],
];
export function problems(files: RepoFile[]): string[] {
  const out: string[] = [];
  let assets = 0,
    suppressions = 0;
  for (const f of files) {
    for (const [re, why] of FORBIDDEN) if (re.test(f.path)) out.push(`${f.path}: never commit this: ${why}`);
    if (f.bytes > LIMITS.fileMB * MB)
      out.push(`${f.path}: over ${LIMITS.fileMB} MB. Compress it in tools/build-assets.mjs.`);
    if (f.path.startsWith('public/')) assets += f.bytes;
    if (f.text === null) continue;
    for (const [re, what] of SECRETS)
      if (re.test(f.text)) out.push(`${f.path}: contains ${what}. This repo is public.`);
    if (/\.(ts|js|mjs)$/.test(f.path) && !/^(test\/|tools\/check-repo)/.test(f.path))
      suppressions += f.text.match(/eslint-disable/g)?.length ?? 0;
  }
  if (assets > LIMITS.assetsMB * MB)
    out.push(
      `public/: ${(assets / MB).toFixed(1)} MB, limit ${LIMITS.assetsMB}. Players download this before their first match.`,
    );
  if (suppressions > LIMITS.lintSuppressions)
    out.push(
      `${suppressions} eslint-disable comments, limit ${LIMITS.lintSuppressions}. Fix the root cause. If a rule is wrong, change it in eslint.config.js with a case in test/lint.test.ts.`,
    );
  return out;
}
function tracked(): RepoFile[] {
  const list = existsSync('.staged-files')
    ? readFileSync('.staged-files', 'utf8')
    : execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  return list
    .split('\0')
    .filter(p => p && existsSync(p))
    .map(path => {
      const bytes = statSync(path).size;
      const binary = /\.(webp|glb|hdr|png|jpg|ktx2|wasm)$/.test(path);
      return { path, bytes, text: binary || bytes > MB ? null : readFileSync(path, 'utf8') };
    });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = problems(tracked());
  for (const p of found) console.error(`✖ ${p}`);
  if (found.length) process.exit(1);
  console.log('repo ok');
}
