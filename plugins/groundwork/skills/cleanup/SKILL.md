---
name: cleanup
description: "Run one cleanup round on a repo that uses doors and flags. Use when the user types /groundwork:cleanup or a schedule runs it."
disable-model-invocation: true
---

# Cleanup

Feature work leaks: a component rebuilt from scratch, a workaround around a door, a raw element where a door exists. A cleanup round collects these leaks in a batch, folds them into doors, and sharpens the flags so the next feature agent finds the right door on its own. The contract is `specs/CLEANUP.md`.

## The model

- **A door** is the sanctioned way to do something. It signs its work through the repo's signing helper: `signOutput(name)` on what it renders, `signRequest(name, init)` on its fetches, `signAction(name, action)` on its server actions. Any file that sits in a door folder is a door, and so is a file that signs, once a person lists it in `doors/config.json` `signedDoors`. An unlisted file that signs outside the door folders is a finding, and a file that starts signing in a change gets no authority from it.
- **A flag** marks a pattern worth watching: an element, a property, an import, an action or an endpoint. Every door that uses the pattern is an authority on it. When unsigned code uses the pattern, the flag lists each authority with what it is for and asks its probing questions. It helps an agent discover the door; it gives no instruction.
- **Cleanup** reads what got through and changes the doors and the flags. It never changes behavior.

## Run a round

```
groundwork cleanup [--round <round>] [--items <id,id>] [--keep]
```

The harness does every git step; its sessions only edit files. It reports what got past the doors at the cleanup base, triages each item real or pedantic, cleans each real item in its own worktree, gates it, opens a PR into the cleanup branch, and has an independent evaluator pass or fail the PR. A PASS merges once the PR's checks pass, unless `review.modes.cleanup` says a person merges. Each finding the evaluator backs with evidence lands in the project store's `observations/cleanup.jsonl`, where the tune harness picks it up.

`--round <round>` resumes a round from its `cache.json`. A failed item reruns with `--items <id>` in a fresh worktree and session.

## Set up a repo

`groundwork doors install --repo <dir> --door-folder <dir> --cleanup` writes the signing helper, the e2e request recorder, `doors/config.json`, an empty `doors/flags.json`, and with `--cleanup` `cleanup/config.json` and an empty `cleanup/seeds.json`. Then:

- run `groundwork doors check --report-only --files <changed files>` in the gate;
- add `recordDoorRequests` as an auto fixture in the Playwright fixtures;
- write the known leaks into `cleanup/seeds.json`.

Ship the flag file empty. Rounds add flags as they find patterns worth discovering.

## Reply

Give the round's counts by section, real and pedantic with a few reasons each, and every item's outcome with its PR and verdict. All of these are in the project store's `rounds/cleanup/<round>/summary.md`.
