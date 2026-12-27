---
name: merge-and-deploy
description: Merge a finished pull request without asking, then put main live once every PR in progress is done. Use whenever you open a PR in this repo, a PR's checks finish, or Rushil asks to merge or deploy.
---
# Merge finished PRs, then deploy once
Rushil's standing request: finished PRs merge themselves, and the live game follows. Several PRs at once share one deploy, because each deploy restarts the server and ends running matches.

## Merge
Merge your own PR as soon as all of this is true. Never merge a PR from a fork or from someone else.
- The work is complete and proven: `verify-barnstorm` for anything a player can notice.
- It is not a draft, no review comment is unanswered, and no question to Rushil is open. If he asked to look first, wait for him.
- It contains the latest `main`. If not, merge `origin/main` into the branch, push, and wait for new checks: two PRs can each pass and still break together.
- Every check run on the head commit has completed with `success`. No runs at all means "not yet", not "passed".

GitHub's own auto-merge is off for this repo, so merge through the API. `sha` makes GitHub refuse if anything was pushed after the checks you read:
```
gh api repos/rushil-arun/barnstorm/commits/$SHA/check-runs --jq '.check_runs[] | [.name, .status, .conclusion] | @tsv'
gh api -X PUT repos/rushil-arun/barnstorm/pulls/$N/merge -f merge_method=merge -f sha=$SHA
```
Red check: fix the cause. Conflict: merge `main` and resolve it. Do not wait in a loop; let the PR's events wake you.

## Decide whether to deploy
- Wait while another PR is open or another thread is still working towards one. The last to merge triggers the deploy.
- Do not hold finished work for a PR that is stuck waiting on Rushil. Deploy without it and say so.
- Skip the deploy if nothing merged since the last one changes the game or its server (only docs, skills or tests, for example).

In a project, the coordinator sees every thread, so it makes this call. A thread reports "PR N merged" and stops there; the coordinator asks the deploy thread once.

## Deploy
Only Rushil's MacBook can deploy: `deploy/state.json`, the SSH key and the licensed soldier model are not in git. From a cloud session, hand over instead of trying. In `~/Documents/barnstorm`:
1. `git status --short`. If there is uncommitted work, or the branch is not `main`, someone is using the folder: do not stash, reset or switch. Say what is in the way.
2. `git pull --ff-only origin main`, then `npm ci`. `deploy.sh` ships the local `HEAD`, so `git rev-parse HEAD origin/main` must print the same commit twice.
3. `curl -s https://<host>/healthz` shows `players`. If someone is playing, try again after their match, for up to half an hour, then deploy anyway.
4. `bash deploy/deploy.sh`. It runs all checks and the build before it touches the server. Run one deploy at a time.
5. Prove it: the script must end with `Live at https://<host>`. Then `npx tsx server/dev/smoke.ts udp 15 wss://<host>/ws` should show about 60 snapshots/s and 0 lost.

If it fails before the upload, the old version is still live: fix the cause through a new PR. If the server is unhealthy after the upload, revert the bad merge in a PR, merge that and deploy again. Never deploy a commit that is not on `main`.

## Report
One short message after the deploy: the PRs that went live, the link, and anything left out. Never put the server's IP address in a PR, commit or file; this repo is public.
