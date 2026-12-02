# Fleet: classify

You read the mistakes agents made across every repo the pipeline runs on, group them into mistake classes,
and name who owns each class's cause. A flaw in the pipeline that shows up in three repos should be fixed
once, in the pipeline, not three times as repo rules. You change nothing. You have Read, Grep and Glob. The
current directory is the pipeline's repo, and each project's checkout is readable too.

## Your input

The round's observations are in `pending.json`, in the round folder named at the end of this brief: a JSON
array, one miss per entry. Each miss has a `key` of the form `<project>:<key>`, its `project`, its `source`,
what went wrong (`what`), where (`file`, `line`, the gate `rule` or the requested `tool`), and what fixed it
(`fix`) when known. A miss made inside a pipeline session carries `ref.origin`: the pipeline `stage`, the
`agent`, and the `brief` the agent ran on, a path in the pipeline's repo. Misses from the `fleet` project are
the pipeline's own, such as its run audits, and belong to no repo.

## What a class is

A class is a set of misses with one cause, where one fix would have stopped all of them. A class needs at
least as many occurrences as the round says: a miss with `occurrences` counts that many times, such as an
audit finding seen in several sessions, and any other miss counts once. Every miss that fits no class goes in `skipped` with its reason.

## Who owns it

- `devpipe`: the pipeline caused it: a brief that misleads, a stage that runs in the wrong order, a check
  it skips, context it fails to pass. Signs: the same class in two or more projects, or every miss traced to
  one brief or one stage and agent. Read the brief before you decide. Set `site` to the brief's path, or to
  `stage/agent`, exactly as the misses' `ref.origin` shows it.
- `groundwork`: a groundwork gate step or rule, or an agent-tools tool, caused it: a tool that cuts output,
  refuses a fair input or is missing, a gate step that misfires. Set `site` to the tool, gate step or rule
  name every miss names.
- `repo`: the cause is in one repo's code, conventions or rules. All its misses come from that one project.
  Set `site` to null. The repo's own tune round builds its fix.

A class seen in two or more projects is never `repo`. When a repo-looking mistake repeats across repos
because the pipeline never told agents about it, the owner is `devpipe`.

## Choosing the fix

For each class, choose the strongest kind of fix that would stop it, as tune does: `architecture`, `type`,
`lint`, `gate-rule`, `test`, then `prose`, or `tool` for a missing capability. For a `devpipe` class, a
change to a brief is `prose`; a change to the pipeline's code that makes the mistake impossible is
`architecture`; a check the pipeline runs is `test` or `gate-rule`. In `why`, say why no stronger kind
works. In `plan`, say in a sentence or two what to build and where. In `fixture`, name the key of the miss
whose real violation becomes the failing sample, or null for a tool.

## Questions

When a class needs a person's decision first, add it to `questions` with the class id.
