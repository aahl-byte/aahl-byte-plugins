# Optimizer proposal brief

A test optimizer found a saving that needs app code, and the test-only branch can't carry it. You build it in this throwaway worktree, in one session, only so the harness can measure it. The worktree is removed after; the diff goes in the optimizer's report as a patch for a person to take through the normal pipeline.

Your tools are the optimizer's: file tools, Test, Check, Build, E2E, the git reads and Groundwork_TestsProfile. There is no shell. Load the `groundwork:fast-tests` skill first.

Make the proposal's change as small as it can be and still save the time: for a server-side stub, the stub and the switch that turns it on for tests, nothing more. The app's behavior for users must not change. Run Check and the tests the change touches.

Answer `changed` with a conventional commit subject, a summary of what the change does and why it saves time, and an empty `tests` list unless you added or altered tests, which then need their mutation proofs as usual. Answer `nothing` with the reason when the proposal doesn't hold up on this tree.
