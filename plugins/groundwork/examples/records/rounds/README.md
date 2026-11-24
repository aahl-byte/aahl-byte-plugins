# Rounds

Each runner harness keeps its round records under `.groundwork/rounds/<rh>/`, git-ignored. Code writes
every file here; AI sessions only return JSON, which a job checks against a schema and saves.

| File | Written after | Holds |
|---|---|---|
| `tune/<round>/pending.json` | the collect job | the misses waiting to be classified |
| `tune/<round>/classes.json` | the classify job | mistake classes, the fix each needs, and the misses skipped (`schemas/classes.schema.json`) |
| `tune/<round>/plan.json` | the plan job | the classes this round builds |
| `tune/2026-11-28/builds/<class>.json` | (a sample) | one build session's answer (`schemas/build.schema.json`), which the run line holds as `build.answer` |
| `tune/runs.jsonl` | each class finishes | one line per class: the misses it used, then what the harness recorded (`build`, `prove`, `gate`, `change`, `pr`) and the outcome |
| `cleanup/<round>/report.json` | the report job | every item found: duplicates, flag hits, raw elements, unsigned requests, seeds |
| `cleanup/<round>/triage.json` | the triage job | each item real or pedantic, with a reason and a plan |
| `cleanup/runs.jsonl` | each item finishes | one line per item: what the harness recorded (`clean`, `gate`, `change`, `pr`, `evaluate`, `merge`) and the outcome |

Each `rh.step` value is saved as `<round>/<name>.json`; `--from <step>` reruns a round on those
files. A session job returns its `answer` and its `session`: the session's id, cost, time and turns.

The tune samples are illustrative. The cleanup samples are real, from inspection-app's first round,
trimmed to three items.
