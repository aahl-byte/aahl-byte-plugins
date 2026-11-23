---
name: tune
description: "Collect this repo's agent misses and convert each mistake seen twice into a proven enforcer. Use when the user types /groundwork:tune."
disable-model-invocation: true
---

# Tune

Skeleton. The contract is `specs/TUNE.md`.

1. `groundwork observe`.
2. Run `workflows/convert.js` with the Workflow tool, passing the observations, the ladder and
   `observe.repeatsBeforeConvert` from the config.
3. One PR per converted class; report each class, its enforcer and its proof.
