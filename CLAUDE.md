# Barnstorm: destructible farm arena FPS (browser)
Goals, in order: realism, low latency, playable matches. 1v1/2v2/3v3, one map, first person. Must hold ~60 fps on an M-series Mac in Chrome.
- `shared/` runs on BOTH sides and is the contract: map data (`Piece` boxes), `World` collision, `stepMove`, `stepArms`, `heldPose`, `protocol.ts`. Change it only when unavoidable, keep `npx vitest run` green, and never add platform APIs or nondeterminism.
- `server/` authoritative 60 Hz sim. Rapier drives loose props only. `client/` predicts the local player with the same shared code.
- Metres, y up, ground at y=0. Yaw 0 looks along -Z. Vectors are plain arrays.
- `assets-src/` (git-ignored raw art) -> `npm run assets` -> `public/assets/` (committed, compressed) + manifest.
- TypeScript is erasable-only: no enums or parameter properties. Import with `.ts` extensions.
- The repo is PUBLIC: never commit `soldier.glb` (Mixamo licence), keys, IPs or `deploy/state.json`.
