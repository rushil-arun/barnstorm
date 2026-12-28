# Toofan: destructible farm arena FPS (browser)
Goals, in order: realism, low latency, playable matches. 1v1/2v2/3v3, one map, first person. Hold ~60 fps on an M-series Mac in Chrome.

**What the game is for:** players split their time fairly evenly between shooting and doing things with realistic objects in the world: driving a car, riding a zip line, scavenging for food to heal, digging with a shovel. A bigger map makes room for this. Judge every gameplay change by it.

## Map of the code
- `shared/` runs on both sides and is the contract: map data (`Piece` boxes), `World` collision, `stepPlayer`, `heldPose`, `protocol.ts`, `parse.ts`.
- `server/` is the authoritative 60 Hz sim; Rapier drives loose props only. `client/` predicts the local player with the same `stepPlayer`.
- `client/env`, `client/actors`, `client/ui` know only `client/api.ts`, never each other. `client/main.ts` and `game.ts` connect them.
- Metres, y up, ground at y=0. Yaw 0 looks along -Z. Vectors are plain arrays.
- `assets-src/` (raw, ignored) -> `npm run assets` -> `public/assets/`.

## Workflow
`npm run check` = format, lint, types, repo guard, tests and build, all in parallel (~5 s; run one with `npm run check:lint` etc.). The pre-commit hook runs it on exactly the staged files; CI repeats it. `npm run format` fixes layout.
`npm run playtest` plays the real game without a screen (~2 min) and saves pictures; CI runs it too. Players notice a change? Add a scenario to `tools/playtest/scenarios.ts`.
When corrected, or when a mistake repeats, follow the `correct` skill: enforce it in code rather than adding a line here.

## Rules and what enforces them
| Rule | Enforced by |
|---|---|
| Client and server step players identically | design: `shared/player.ts`; lint: `stepMove`/`stepArms` import ban; test: prediction parity |
| Shared and sim code is deterministic: no clock, no unseeded randomness | lint |
| `shared/` has no platform APIs; client, server, env, actors and ui stay separate | lint: import bans |
| Untrusted data enters through `shared/parse.ts` | lint: `JSON.parse` ban; test: mutated messages |
| Timers die with their owner; one frame loop | design: `client/timers.ts`; lint |
| No HTML from strings | lint |
| Every message and union case is handled | lint: exhaustive switch |
| No lost promises, `any`, compiler silencing, skipped tests or sleeps in tests | lint |
| No red commits, no broken builds | pre-commit hook, CI |
| No Mixamo file, secrets, server addresses or oversized art in this public repo | `tools/check-repo.ts`, `.gitignore` |
| Core features work in the real game | CI: `tools/playtest/` |
| Checks themselves work | `test/lint.test.ts` fails a real mistake against each |

## Judgement (nothing enforces these)
- Look at what you render. A screenshot reviewed critically beats a passing build.
- Comments explain why something surprising is right, never why a shortcut is acceptable.
