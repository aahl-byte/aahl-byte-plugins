---
title: Section verdicts
summary: The owner judges proposed scenarios and instructions one section at a time, and the gate refuses a changed section whose exact text was not approved.
intent: >
  An agent that can edit the text saying what is right can make its own mistake
  right. The owner approves exact text, and the gate compares what a change
  holds with it, whichever tool wrote the edit.
parent: RUN.md
children: []
sources:
  - lib/sections/**
  - lib/gate/steps/sections.ts
tags: [sections, approval, gate]
---
# Section verdicts

- **Off by default.** A config with a `sections` part locks the files `sections.locked` globs name: by default every
  `.feature` file, `INTENT.md` and `INTENT_*.md`, `CLAUDE.md`, `AGENTS.md`, `SKILL.md`, and the markdown under
  `.claude/`'s skills, commands, agents, rules and workflows and under `.agents/skills/`. Dot folders match `**`.
- **A section** is one scenario of a `.feature` file, named `<Feature> > <Scenario>`; that file's description, named
  `<Feature> (description)`; or one heading of any other locked file with the text down to the next heading, named
  `<path> > <heading> > <subheading>`. Text above the first heading is the section `(top)`.
- **A scenario's text** includes the Background and tags it runs with, so editing either changes every scenario under it.
- **A description's text** is every line outside the scenarios and Backgrounds: the `Feature:` line, comments above it,
  the prose below it, and each Rule's title and description. So every feature has one, if only its title. A `>` in the
  title is written `›` in the section's name, so no scenario can share it. `Source:` lines that name only paths are left
  out, so they are not locked; one holding other words is description.
- **Text is the same** when only spacing and line breaks differ. A line starting with `#` keeps its line break, so
  joining lines cannot turn a step into a comment.
- **Moves and renames.** A scenario may move between files and features, and a heading within its file, with no new
  approval while its text is the same. A heading moved to another file is a new section, since it then instructs
  other work. A new title is new text: `--replaces` proposes it in place of the old section, and approving it also lets
  the old one go, once the new one is there.
- **A new feature title** is a rename of the description, `--replaces "<Old title> (description)"`. That one approval
  carries every scenario whose text is approved or in the specs under the old title. A scenario edited in the same draft
  is proposed as replacing its old self.
- **Verdicts** are approved, denied or changes requested, which needs a note; a section with none is waiting. A
  verdict names the revision it judged, so a review of text that has since changed is refused. A review records all its
  verdicts or none. The latest approved revision is in force until a later one is approved or it is judged again.
- **Proposing** (`groundwork sections propose`) takes the text a file would hold, and records the sections that differ
  from the approved text or the specs. Returning the text changes were requested on is refused and records nothing.
  Text the owner denied is denied again. `groundwork sections ask` puts a question on a note.
- **The gate's `sections` step** runs in every check of a locked repo, whatever `--steps`, `--files` or tags say, and
  its verdict is never reused from an earlier run. It compares the sections at the change's base with those in the
  working tree, or the index with `--staged`, and refuses each one added, edited or removed that is not approved.
- **Verdicts come through `VerdictSource`** in `lib/sections/types.ts`. The one implementation reads
  `sections/ledger.jsonl` in the project store. When a source fails, answers with something else or takes over 15
  seconds, the step refuses each changed section and says why. A change to no section asks nothing.
- **Who can forge an approval.** The guard keeps Edit and Write out of the store in a role session, and
  `groundwork sections review` refuses one. Any process running as the owner's user can still write the ledger or run
  the review command, an agent with a shell included. Each entry records the user, role and Claude session that wrote
  it, which that process can also fake.
- **What the lock does not see**: a change no gate judges, such as a push with the hooks skipped, and a check measured
  from another `--base`.
