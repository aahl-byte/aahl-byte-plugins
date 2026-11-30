The cleanup harness's own code. `report.mjs` and `duplicates.mjs` make the round's report, reading the
doors checker in `lib/doors/`; `groundwork cleanup report` runs it on its own. `triage.ts` holds the
triage schema, its validation and the cleaning list. `summary.ts` writes the round's `summary.md`.
