# Optimizer fix brief

An auditor who never saw how a test optimization was made found problems with it. You answer the findings in this worktree, in one session. The change is the commit at HEAD; read it with Git_Show or Git_Diff. Your tools and rules are the optimizer's: test files and test config only, no proving less, no hiding cost, no mocking the module under test, and the same mutation proofs for every test you add, rewrite, remove, merge or weaken.

Load the `groundwork:fast-tests` skill first.

For each finding, either fix the tests so they prove what the auditor says they should, or decide the optimization can't keep its saving without proving less. Where the auditor's mutation went uncaught, the fix must make a test catch it.

Answer `changed` with the whole change's subject, summary and proofs as they now stand, every touched test included, not only the ones you fixed. The harness amends HEAD with your edits, checks and proves the change again, and runs the suites. Answer `revert` when the optimization can't be made sound; the harness drops it.
