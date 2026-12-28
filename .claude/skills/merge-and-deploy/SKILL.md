---
name: merge-and-deploy
description: Merge a finished pull request without asking, and check that main reaches the live game. Use whenever you open a PR in this repo, a PR's checks finish, or Rushil asks to merge or deploy.
---
# Merge finished PRs; the server does the rest
Rushil's standing request: finished PRs merge themselves, and the live game follows.

## Merge
Merge your own PR as soon as all of this is true. Never merge a PR from a fork or from someone else.
- The work is complete and proven: `verify-toofan` for anything a player can notice.
- It is not a draft, no review comment is unanswered, and no question to Rushil is open. If he asked to look first, wait for him.
- It contains the latest `main`. If not, merge `origin/main` into the branch, push, and wait for new checks: two PRs can each pass and still break together.
- Every check run on the head commit has completed with `success` (`release` is skipped until the merge). No runs at all means "not yet", not "passed".

GitHub's own auto-merge is off for this repo, so merge through the API. `sha` makes GitHub refuse if anything was pushed after the checks you read:
```
gh api repos/{owner}/{repo}/commits/$SHA/check-runs --jq '.check_runs[] | [.name, .status, .conclusion] | @tsv'
gh api -X PUT repos/{owner}/{repo}/pulls/$N/merge -f merge_method=merge -f sha=$SHA
```
Red check: fix the cause. Conflict: merge `main` and resolve it. Do not wait in a loop; let the PR's events wake you.

## How main goes live
The server looks for a new build every few minutes; nobody has to deploy.
1. After a merge, CI repeats `check` and `playtest` on `main`, then its `release` job publishes `build-<number of commits>`.
2. `deploy/update.sh` on the server downloads it, waits until nobody is playing (at most half an hour), and restarts the game. If the new build is unhealthy it goes back to the old one and skips that build.

Confirm that the `release` job succeeded, and a few minutes later that the site is healthy and its `build` is that number:
```
gh api repos/{owner}/{repo}/releases/latest --jq '[.tag_name, .target_commitish] | @tsv'
curl -s https://toofangame.duckdns.org/healthz
```
A cloud session may not be allowed to reach the site. Then say that it was not checked; do not call it live.
Bad build live? Revert the merge in a PR and merge that. Never delete a release to undo one: the server only moves forward.

## Deploy by hand
Needed only when `deploy/`, the character model or the server's setup changes, or when updates stop arriving. Only Rushil's MacBook can: `deploy/state.json` and the SSH key are not in git. From a cloud session, hand over instead of trying. In that computer's checkout:
1. `git status --short`. If there is uncommitted work, or the branch is not `main`, someone is using the folder: do not stash, reset or switch. Say what is in the way.
2. `git pull --ff-only origin main`, then `npm ci`. `deploy.sh` ships the local `HEAD`, so `git rev-parse HEAD origin/main` must print the same commit twice.
3. `curl -s https://<host>/healthz` shows `players`. If someone is playing, try again after their match, for up to half an hour, then deploy anyway.
4. `bash deploy/deploy.sh`. It runs all checks and the build before it touches the server. Run one deploy at a time.
5. Prove it: the script must end with `Live at https://<host>`. Then `npx tsx server/dev/smoke.ts udp 15 wss://<host>/ws` should show about 60 snapshots/s and 0 lost.

If it fails before the upload, the old version is still live: fix the cause through a new PR. Never deploy a commit that is not on `main`.
On the server, `systemctl list-timers toofan-update.timer` and `journalctl -u toofan-update` show what the updater did.

## Report
One short message: the PRs that merged, whether their build is published, and anything left out. Never put the server's IP address in a PR, commit or file; this repo is public.
