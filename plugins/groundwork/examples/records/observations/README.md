# Observations

Each file holds one source's misses, one JSON line per miss. In a repo they sit in
`.groundwork/observations/<source>.jsonl`, git-ignored. Code writes them and nobody edits them: the
gate, a pipeline and the cleanup round append their own, and `groundwork observe` collects todo and
requests. The tune RH reads them into each round's `pending.json`, and an agent reads them through the
`Groundwork_Observations` tool.
`schemas/observation.schema.json` defines a line.

| Field | Holds |
|---|---|
| `at` | when the miss happened, UTC |
| `source` | gate, todo, requests, reviews, transcripts or cleanup |
| `key` | a stable id, so collecting a source twice never counts a miss twice |
| `branch`, `sha`, `file`, `line` | where it happened, when known |
| `rule` or `tool` | the gate rule that failed, or the tool an agent asked for |
| `what` | what went wrong, in one sentence |
| `fix` | what fixed it or what was needed, when known |
| `evidence` | for cleanup findings: the command, screenshot or behaviour that showed it |
| `ref` | where the original record is: a todo id, a ledger line, a round and item |

These samples are illustrative and built to be read together. Three pairs of repeated misses become
the three classes in [`../rounds/tune/2026-11-28/classes.json`](../rounds/tune/2026-11-28/classes.json),
and the two misses seen once appear there as skipped.
