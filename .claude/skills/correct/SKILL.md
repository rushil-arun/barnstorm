---
name: correct
description: Use whenever the user corrects something, a bug repeats, or you are about to write "remember to..." in CLAUDE.md, a comment, or a hand-off. Turns the lesson into something the repo enforces.
---
# Turn a correction into a check
Adapted from Lauren Tan's pstack `correct` skill (MIT) for this repo.

1. Name the mistake class and find its evidence (commit, file, review note). Fix the instance.
2. Enforce it at the highest level that works:
   1. **Design**: one owner, one way. Example: `stepPlayer` replaced three rules the client had to copy from the server.
   2. **Types**: make the bad state unwritable (`Record<Mat, ...>`, unions with exhaustive switches, unit names such as `verticalFovDeg`).
   3. **Lint**: `eslint.config.js`. The message must say what to do instead.
   4. **Repo guard**: `tools/check-repo.ts`, for files, sizes and secrets.
   5. **Test**: seeded and tick-driven. Assert behaviour, not internals.
   6. **Prose**: only for judgement calls. Nothing fails when it is ignored.
3. Prove it: add the real mistake to `test/lint.test.ts` (or a behaviour test) and watch it fail without the check.
4. Update the rule table in CLAUDE.md. Delete a rule once its mistake is impossible.

Never weaken a check to get past it. If a rule is wrong, change the rule and its proof in a commit of their own, and say so in the report.
