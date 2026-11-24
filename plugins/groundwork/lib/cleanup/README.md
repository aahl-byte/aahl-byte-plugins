The cleanup harness's own code. `triage.ts` is here: the triage schema, its validation and the
cleaning list. `report.mjs` and `duplicates.mjs`, with their tests, move here from
`plugins/pstack/scripts/cleanup` together with the doors checker, which `report.mjs` imports. Until then
`rh/cleanup.rh.ts` runs everything but the report job: copy a report made elsewhere into the round's
folder as described in `specs/CLEANUP.md` and run with `--round <round>`. `summary.ts` writes the round's `summary.md`.
