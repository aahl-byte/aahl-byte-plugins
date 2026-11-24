The cleanup harness's own code. `triage.mjs` is here: the triage schema, its validation and the
cleaning list. `report.mjs` and `duplicates.mjs`, with their tests, move here from
`plugins/pstack/scripts/cleanup` together with the doors checker, which `report.mjs` imports. Until then
`rh/cleanup.rh.mjs` runs everything but the report job: copy a report made elsewhere into the round's
folder and run with `--from triage`. `summary.mjs` writes the round's `summary.md`.
