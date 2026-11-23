# Rounds

Each runner harness keeps its round records under `.groundwork/rounds/<rh>/`, git-ignored. Code writes
every file here; AI sessions only return JSON, which the RH checks against a schema and saves.

| File | Written after | Holds |
|---|---|---|
| `tune/<round>/classes.json` | the classify session | mistake classes, the fix each needs, and the misses skipped (`schemas/classes.schema.json`) |
| `tune/<round>/builds/<class>.json` | each build session | what was built and the proof that ran (`schemas/build.schema.json`) |
| `tune/runs.jsonl` | each class finishes | one line per class: its sessions' cost and time, proof, gate, PR and outcome |
| `cleanup/<round>/report.json` | the report step | every item found: duplicates, flag hits, raw elements, unsigned requests, seeds |
| `cleanup/<round>/triage.json` | the triage session | each item real or pedantic, with a reason and a plan |
| `cleanup/runs.jsonl` | each item finishes | one line per item: its sessions, gate, PR, evaluator verdict and outcome |

The tune samples are illustrative. The cleanup samples are real, from inspection-app's first round,
trimmed to three items.
