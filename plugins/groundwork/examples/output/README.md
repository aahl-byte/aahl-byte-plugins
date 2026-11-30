# Command output

Every read command takes `--json` and prints one JSON object. People read the plain output; skills,
runner harnesses and MCP tools read the JSON. These samples are built from inspection-app's real setup.

| Sample | Command | Read by |
|---|---|---|
| [`assess.json`](assess.json) | `groundwork assess --json` | adopt: what the repo has, and the TODOs left for a person |
| [`doctor.json`](doctor.json) | `groundwork doctor --json` | adopt after install, and anyone checking a repo: each part on, off, or broken with its fix |
| [`check.json`](check.json) | `groundwork check --json` | the Stop hook and the `Check` tool: each gate step, and each failure with its fix |
| [`rules-prove.json`](rules-prove.json) | `groundwork rules prove <id> --json` | tune's build session, through `Groundwork_RuleProve`: each sample and whether it failed or passed as it should |
