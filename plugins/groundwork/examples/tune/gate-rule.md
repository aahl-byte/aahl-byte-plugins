# A mistake that becomes a gate rule

Agents working in inspection-app kept committing changes to `tsconfig.json` that nobody meant to
make. The dev server caused them: when `next dev` runs with a custom build folder, it rewrites
`tsconfig.json` by itself, and the agent then commits the rewrite along with its real work.

```mermaid
flowchart LR
  A["next dev rewrites<br/>tsconfig.json"] --> B["agent commits it<br/>with its work"]
  B --> C["observe records<br/>the same miss twice"]
  C --> D["groundwork adds a gate rule:<br/>tsconfig.json must match the base"]
  D --> E["the next agent is told<br/>to restore the file"]
```

**What groundwork saw.** Observe recorded the same miss twice, once from a review and once from the
gate. The two lines below show the shape of what observe records; they are illustrative, not copied
from a real ledger.

```json
{"source":"reviews","file":"tsconfig.json","what":"PR changed tsconfig.json include paths","fix":"reverted to base"}
{"source":"gate","file":"tsconfig.json","what":"typecheck passed locally, failed on the base","fix":"reverted to base"}
```

**Where the fix goes.** groundwork tries the strongest fix first. Changing the app's structure can't
help, because Next.js makes the rewrite, not the app. Types and lint rules don't read JSON files. A
gate rule can catch it: the rule compares `tsconfig.json` with the base branch and fails when they
differ.

**The rule.** [`../rules/tsconfig-untouched.mjs`](../rules/tsconfig-untouched.mjs). When it fails, it
tells the agent the exact command that restores the file: `git checkout <base> -- tsconfig.json`.

**The proof.** Before the rule is kept, `groundwork rules prove` runs it on two samples. A change to
`tsconfig.json` must fail, and a change to an app file alone must pass.
