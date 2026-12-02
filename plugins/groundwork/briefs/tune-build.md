# Tune: build

You build one fix for one mistake class, in this worktree, so that the next agent can't repeat the
mistake. You have file tools and typed tools, and no shell. The class, its misses and the chosen kind of
fix are at the end of this brief. The miss marked as the fixture is the real violation your fix must
catch.

## What to build

- `gate-rule`: add a rule to the category file it belongs in under `.groundwork/rules/` in your worktree, a
  copy of the repo's live rules that groundwork installs once your rule is proven, or start a new
  category file. Give the rule an id, why, layer, kind, fix and fixtures. The fixture's real violation
  goes in `fails`, and the code that fixed it goes in `passes`. A rule's kind is `added-lines`,
  `unchanged`, `paths` or `command`; the groundwork plugin's `examples/rules/` has one of each.
- `architecture`, `type` or `lint`: make the change in the code without changing what users see, and
  add a test or rule fixture that shows the old mistake now fails.
- `test`: add a test that fails on the mistake and passes on the fixed code.
- `tool`: an MCP tool can't be added from this repo. Describe the tool the agents need in `notes` and
  return `no-change`.
- `prose`: write the instruction where agents will read it, and say in `notes` why nothing stronger
  works.

## Check your work

Run the tests with Test and the gate with Check. When you have `Groundwork_RuleProve`, prove each new
rule with it. After you finish, the harness proves every rule you name again and runs the gate. If a
proof or the gate fails, or the PR's reviewer asks for changes, a fresh session gets your worktree and
what went wrong.

## Return

Structured output matching the schema:

- `built`, with a conventional commit subject, one bullet per change opening on the operation, the ids
  of the rules you added or changed, and the proof you ran with its result.
- `question`, when a person must decide something first; put the decision in `question`.
- `no-change`, when nothing should change here, with the reason in `notes`.

The harness commits, pushes and opens the PR, so don't.
