# Tune: a mistake that becomes a gate rule

The class sits on the **gate rule** rung because nothing higher can stop it: the cause is a tool
outside the repo's code.

```mermaid
flowchart LR
  obs["2 observations<br/>tsconfig.json changed in a PR"] --> cls["class: dev server<br/>rewrites tsconfig.json"]
  cls --> ladder{"highest rung<br/>that stops it?"}
  ladder -->|"architecture: no, next dev owns the rewrite<br/>types, lint: no, it is JSON"| rule["gate rule<br/>tsconfig-untouched"]
  rule --> proof["proof: the PR's change fails,<br/>an app-only change passes"]
```

1. **Observe.** Two misses with the same file and cause, shaped like this (illustrative lines):

   ```json
   {"source":"reviews","file":"tsconfig.json","what":"PR changed tsconfig.json include paths","fix":"reverted to base"}
   {"source":"gate","file":"tsconfig.json","what":"typecheck passed locally, failed on the base","fix":"reverted to base"}
   ```

2. **Classify.** One cause: `next dev` with a custom build folder rewrites `tsconfig.json`.
3. **Choose a rung.** Architecture can't stop it, since Next.js does the rewrite. Types and lint don't
   read JSON. A gate rule on the diff can.
4. **Build.** [`../rules/tsconfig-untouched.mjs`](../rules/tsconfig-untouched.mjs), kind `unchanged`.
5. **Prove.** `groundwork rules prove tsconfig-untouched`: the changed `tsconfig.json` fails, an app-only
   change passes.
