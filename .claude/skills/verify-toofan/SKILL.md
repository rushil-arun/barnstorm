---
name: verify-toofan
description: Prove a change works in the running game. Use after changing gameplay, graphics, UI or networking, before calling it done, and before a deploy.
---
# Verify Toofan in a real browser
Structure adapted from Lauren Tan's pstack `create-verification-skill` (MIT). `npm run check` proves the code is consistent; only this proves that the game works.

## Without a screen
`npm run playtest -- --out <scratch dir>` plays every scenario in `tools/playtest/scenarios.ts` through the real client, network and server, in about two minutes, and fails if one breaks. It needs no graphics card, so it is the way to verify in a cloud session, and CI runs it on every PR. `--only <text>` picks scenarios.
- **Open the pictures it saves.** A pass says that the numbers are right, not that it looks right.
- Add a scenario for every change a player can notice, and watch it fail without the change.
- It draws only the pictures, so it cannot measure frame rate. Compare the draw calls and triangles it prints with those of `main`, and leave feel and smoothness to a real computer.

## Launch
Run in the background: `tools/play.sh <scratch dir> <port>`. It builds a frozen development snapshot, so other people's edits cannot leak into the test. Ready when `curl -sf 127.0.0.1:<port>/healthz` answers.
Open it in Chrome with the Claude in Chrome tools, in a visible tab. Loading is done when `window.__bs.drive` exists; poll for that instead of sleeping.

## Drive (`client/dev/drive.ts`)
| Goal | Call |
|---|---|
| Quiet 1v1, opponent stands still | `await __bs.drive.sandbox()` |
| Match against bots | `await __bs.drive.practice(2)` |
| Walk (straight lines: route around walls) | `await __bs.drive.go([[x, z], ...])` |
| Aim, press, hold | `aim([x,y,z])`, `await press(B.USE)`, `hold(B.FWD)`, `hold(0)` |
| Read the result | `state()`: position, health, held prop, zip, broken pieces, corrections |
Prop ids are not map indices: look props up by kind and position in `__bs.game.props`. A round lasts 120 s.

## Feature map: what must be true
| Feature | Check | Pass |
|---|---|---|
| Join | Menu, practice, no name typed | Live round, `transport` is `UDP` |
| Carry, throw, kick | hay by (-26, 14.3), barrel at (-24, 6) | `held` changes, prop moves > 2 m |
| Bomb | (-1, 4.4), throw at the barn's east wall | > 100 pieces broken, frame still stands |
| Ladder | (-9.1, 3) in the barn, `B.PLACE`, walk into it | y rises above 3 |
| Silo and zip line | climb at (-1, -15.8), ride from (0.6, -17.2) | `zip` is 0, lands on the balcony at y = 3 |
| Prediction | any of the above | `corrections` stays in single digits, apart from shoving loose props (under 1 cm each) and one per respawn |
| Frame time | rAF deltas over 300+ frames, no screenshots meanwhile | median < 12 ms, p95 < 16 ms |
| Online | `node server/dev/smoke.ts udp 15 wss://<host>/ws` | 60 snapshots/s, 0 lost |

## Evidence
Take screenshots and look at them critically: hands, floating objects, darkness, repetition, overlapping text. Report numbers with their conditions (window size, what else was running).
## Traps
- Other tabs or agents rendering 3D share the GPU: hitches with 2-3 ms of game JS are theirs. Measure again when it is quiet.
- Chrome refuses pointer lock under automation. The game then follows the free cursor, so clicks and keys still work.
- Seen through a hole, the far side of a building looks like floating debris. Look from a second position before reporting it.
