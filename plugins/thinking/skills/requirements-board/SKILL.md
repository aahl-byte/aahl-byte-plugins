---
name: requirements-board
description: The default way to show, review, refine or approve requirements with the user. Load whenever Gherkin scenarios, .feature files, acceptance criteria or a spec are ready for the user to read, steer or accept, when asked to "show the specs", "put the requirements on a page" or "review the requirements", and when the user says they have finished answering a board. Builds one claude.ai artifact from any folder of .feature files, a column per category, with accept, deny and request-changes icons on every requirement, and reads the saved answers back. Use it in place of the spec-board skill, a whiteboard, a tabbed page or a todo Review tab, unless the user asks for one of those.
---

# Requirements board

The user reads every requirement on one screen, in columns by category, domain and use case, and answers each on its card. You publish the board, they answer, you revise the `.feature` files and republish to the same artifact, until everything is accepted. Write the requirements themselves with `thinking:requirements`.

The page and its generator are finished. Publish what `board.py` writes, and leave the layout as it is unless the user asks for a change.

## 1. Arrange the board

A folder of `.feature` files is enough to build from. Add a `board.yaml` beside them to give the user the columns that make a board readable:

```yaml
title: Online bank, phase 1
milestones:                       # in build order
- can: move money between your own accounts   # shown as "You can move…"
  stage: phase 1
  importance: essential
  status: planned
legend:
  modes:
  - {mode: no mode, means: 'these are there, and others may be too'}
  - {mode: '{only}', means: 'these and no others of the same kinds, in any order'}
  - {mode: '{ordered}', means: 'exactly these, in this order'}
  - {mode: '{none}', means: none of these are there}
  terms:
  - {term: What a test starts with, means: nothing except what its Givens make}
  - {term: 'acct:', means: a bank account}
  verbs:
  - {verb: has, means: read what is saved}
  - {verb: shows, means: 'read the screen, within 2 s'}
  - {verb: closes, means: 'an account stops taking transactions but keeps its history'}
decisions:
- text: 'QUESTION 1. How far back does the history go? Suggested: 7 years.'
  why: people look up old payments at tax time
- text: A closed account can't be opened again.
  why: opening a new one takes a minute
categories:
- name: Accounts
  features:
  - file: accounts.feature
    use_cases:
      Start and stop: [Open an account, Close an account]
      Use the money: [Move money between accounts]
```

- **Every part is optional.** A part left out has no column. Without `categories`, each subfolder is one; without `use_cases`, the file's `Rule` titles group its scenarios.
- **Name categories by domain and use cases by what the user is trying to do.** Order both so that a thing appears before whatever depends on it.
- **Put every mode, prefix and verb in the legend.** It is the glossary `thinking:requirements` asks for. List only the modes this project uses, and add its own beside them.
- **Listing `modes` turns on the checks for `thing verb{mode} [list]` steps.** A board without them keeps the older checks, which want `still` on a Then that repeats a Given. Convert the `.feature` files and add `modes` together. Reworded cards ask the user again, so say so before converting a board with answers.
- **Write an open question as `QUESTION <n>.` with a suggestion in it.** Its tick means "use the suggestion". Any other entry is a decision you made for the user, which they can accept or change.

## 2. Build and publish

```sh
python3 <this skill's folder>/scripts/board.py build <spec folder> --out <build folder>
```

It writes `index.html` and `specs.json`. Use a build folder git ignores. It exits 1 with warnings when `board.yaml` and the files disagree, or a scenario breaks a rule of `thinking:requirements` that a script can check: everything still shows, but fix them before publishing. It exits 2 when nothing could be built.

The scenario warnings name:

- a scenario with no `Then` that is a change, or with several Whens
- a page that a `Then` reads with `shows` before a Given or When `opens` it, and the same for any other type the spec opens
- "exactly" or a pronoun in a step
- a mode, verb or prefix missing from the legend
- a word used as both a type and a verb

They can't tell whether a scenario is right, so a quiet build still needs that skill's self-check.

**First publish:**

1. Publish both files with the artifacts `publish_files` tool, with `title` and an `icon`.
2. Declare the store that holds the answers with `declare_capabilities`, so that only the owner can write:
   `{"db": {"rules": [{"path": "verdicts", "read": "view", "write": "owner"}]}}`
3. Check it with `read_declaration`, then list the `verdicts` collection with `db_list`. A new board has none.
4. Record the artifact's slug, the spec folder and the build command where the repo's agents will find them, such as its CLAUDE.md, so later sessions update this board.

**Every later publish:** send both files with that `slug` and the live `base_version`. A new artifact would start without the saved answers.

Give the user the link, and ask them to tell you when they are done, because the page doesn't notify you.

## 3. Read the answers

List the collection with `db_list`: collection `verdicts`, `limit` 1000, `as_file` true. Follow `nextCursor` if there is one, and join the files. Then sort the answers against the current text:

```sh
python3 <this skill's folder>/scripts/board.py answers <spec folder> <saved file>
```

- **An answer counts only while its text matches the requirement.** The report lists reworded ones as waiting again, and the card asks the user again with the new lines highlighted.
- **Accepted** requirements may be built. A card with no answer is still waiting, so never treat it as accepted.
- **Changes requested:** revise that requirement as its note says. If the note leaves a behaviour undecided, ask the user.
- **Denied:** take the requirement out, or ask if the note calls for something else.
- **An accepted question** settled on your suggestion. Write the answer into the scenarios, then remove the question.
- **Renaming a scenario, a feature file or its folder leaves the old answer behind,** and the card asks again. The report lists it under "renamed or removed". Say so to the user when you rename something they had accepted.
- **Never write to `verdicts`.** Those are the user's answers, and a changed one can't be told from theirs.

After revising, rebuild, republish, and tell the user in one line which cards need them again.

## Self-check

- Did the build finish with no warnings?
- Is every mode, prefix and verb in the legend?
- Did you publish to the board's existing artifact?
- Is everything you are about to build in the Accepted list?
