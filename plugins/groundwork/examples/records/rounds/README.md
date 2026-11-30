# Rounds

Each runner harness keeps its round records under `.groundwork/rounds/<rh>/`, git-ignored. Code writes
every file here; AI sessions only return JSON, which a job checks against a schema and saves.

| File | Written after | Holds |
|---|---|---|
| `tune/<round>/cache.json` | each job and each class | `TuneCache`: the pending misses, the classes, the plan, and each class's line by id |
| `tune/2026-11-28/classes.json` | (a sample) | the cache's `classes`: mistake classes, the fix each needs, and the misses skipped (`schemas/classes.schema.json`) |
| `tune/2026-11-28/builds/<class>.json` | (a sample) | one build session's answer (`schemas/build.schema.json`), which the run line holds as `build.answer` |
| `tune/runs.jsonl` | each class finishes | one line per class: the misses it used, then what the harness recorded (`build`, `prove`, `gate`, `change`, `pr`) and the outcome |
| `cleanup/<round>/report.json` | the report job | every item found: duplicates, flag hits, raw elements, unsigned requests, seeds |
| `cleanup/<round>/cache.json` | each job and each item | `CleanupCache`: the report, the triage, the plan, and each item's line by id |
| `cleanup/round-0/triage.json` | (a sample) | the cache's `triage`: each item real or pedantic, with a reason and a plan |
| `cleanup/runs.jsonl` | each item finishes | one line per item: what the harness recorded (`clean`, `gate`, `change`, `pr`, `evaluate`, `merge`) and the outcome |

A rerun of a round with `--round <round>` skips every job and item its `cache.json` holds, and retries
an item whose outcome is `error` unless it had opened a PR. A session job returns its `answer` and its `session`: the session's id, cost, time and turns.

The tune samples are illustrative. The cleanup samples are real, from inspection-app's first round,
trimmed to three items.
