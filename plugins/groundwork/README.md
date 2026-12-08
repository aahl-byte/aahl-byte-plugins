# groundwork

> Working name. Adopt, the run mechanics, observe and the tune and cleanup harnesses run; `skills/tune/SKILL.md` is the one file still marked Skeleton.

Install the CLI with `npm link` in this folder; it needs Node 22.18 or later.

groundwork tunes a repo into an environment where an agent with no shell can work unattended. The
agent's work comes out small, proven and safe to run beside other agents, because the environment
holds those properties rather than the agent's habits. When an agent makes the same mistake twice,
groundwork turns that mistake into a check.

```mermaid
flowchart LR
  adopt["Adopt<br/>fit the repo once"] --> run["Run<br/>every session stands on these"]
  run -->|misses| tune["Tune<br/>learn from what went wrong"]
  tune -->|new checks, tools, doors| run
```

Start at [`specs/ARCHITECTURE.md`](specs/ARCHITECTURE.md).

| Path | Holds |
|---|---|
| `specs/` | the contract, in the manage-specs format |
| `bin/groundwork.mjs` | the CLI: people, hooks and git hooks call it |
| `lib/` | the engine, one folder per mechanic, and `harness/`, which runs a runner harness and gives it `rh` and a command line |
| `hooks/` | session hooks; each does nothing in a repo whose project store has no `config.jsonc` |
| `rh/` | runner harnesses (`*.rh.ts`): tune and cleanup, each an async function that calls its jobs in order |
| `jobs/` | one function per file, with a `meta` naming why it exists and what it changes; `shared/` holds the gate and ship |
| `briefs/` | the brief each runner harness session starts from |
| `skills/` | `adopt`, `tune` and `cleanup`, typed by a person; `story-code`, the standard every block of code is written to; `fast-tests`, the playbook for tests and test infrastructure; and `lod-fcis-architecture`, where code goes and what it is called: levels by vocabulary, rules in pure `*.core.ts` files named by their spec, effects in a thin shell |
| `templates/` | what `groundwork install` writes into a repo |
| `examples/` | configs, rules, a sample of every record groundwork keeps and every `--json` output, and mistakes walked through to their enforcer |
| `schemas/` | the config, an observation, and what classify and build sessions return |

The idea that agent mistakes should become checks, and the standard of small, proven work, come
from Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT).
