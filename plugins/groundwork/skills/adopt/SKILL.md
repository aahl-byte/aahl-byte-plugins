---
name: adopt
description: "Fit groundwork to this repo: assess it, write its config, install the parts, and run the doctor. Use when the user types /groundwork:adopt."
disable-model-invocation: true
---

# Adopt

The contract is `specs/ADOPT.md`.

1. `groundwork assess`, and read its todo list.
2. `groundwork init`. It writes the project store's `~/.groundwork/<project>/config.jsonc`, and refuses when that config exists (edit it instead) or when the repo's `.TODO` is not a todo link (run `todo link` first).
3. Settle each `// TODO:` line in the config with the person, then delete the line. Read the repo's
   own scripts before confirming a `run` command's arguments.
4. `groundwork install`, then `groundwork doctor`; report each part on, off or broken, with the fix
   for each broken one.
5. `groundwork tests run --all`, then `groundwork tests profile`. Report each suite's time against
   its budget and the profile's findings; load the `fast-tests` skill before acting on them.
