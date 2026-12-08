---
name: lod-fcis-architecture
description: Load in a codebase built in levels (source files whose first line names an LOD level, rules in `*.core.ts` files) before adding a feature, rule or fix, before creating, moving or naming a file or function, and when deciding where a change belongs; also when converting a codebase to levels or laying out a new one. Covers the LOD architecture - files sorted into levels by the words they use (app, screen, feature, step, kit), each told in the names of the level below; every business rule a pure function in a `*.core.ts` file that the owning spec names; effects in a thin shell that follows the rules; plain code beside its caller; verb-and-object names whose verb says whether a call runs an effect; the tests each kind of file gets; the gates that hold the shape; and the misfits log for code that doesn't fit yet.
---

# LOD + FCIS architecture

Code built this way can be read one file at a time. Each file tells its story at one level of detail (LOD), and each business rule lives in one pure function that a spec names. Every function name says whether calling it runs an effect. A person or an agent can then place a change by answering three questions: what level is it, is it a rule, and what is it called.

This builds on `story-code`, which every block still follows. A worked example in generic pseudo-code is in [`references/examples/bulk-update/`](references/examples/bulk-update/README.md): one feature as a tree of files, from its screen to its rules, effects, spec rows, tests and a misfit record.

## Levels

A file's level comes from the words it uses, not from how deep it sits in the call graph.

| LOD | Name | Answers | Its lines name |
|---|---|---|---|
| 0 | App | What is this product for? | screens |
| 1 | Screen | What can I see and do here? A page, panel or modal. | what is shown, and which feature each action runs |
| 2 | Feature | What happens when I do that? | steps and rules, in business words |
| 3 | Step | How does that part get done? One save, upload, read or message. | requests, rows, counts, messages |
| 4 | Kit | Nothing about the business. Generic, or generated from a schema. | code |

**A file tells its story in the names of the level below it.** A screen reads as features, and a feature reads as steps and rules. A file may also place pieces of its own level beside it, such as a screen holding a panel, and any level may use kit. A file that reaches two levels down is telling its story in the wrong words. Move the detail into a piece at the level in between.

The first line of every file names its level, whether it is core or shell (plain code names neither; see below), and what it answers. Keep it plain ASCII so a gate can match it:

```ts
// LOD 2 | Feature | core: the rules for bulk-updating tasks. Spec: TASKS.md > Bulk update rules.
```

A test file's first line names the level and kind of the file it tests, followed by `test`, for example `// LOD 2 | Feature | core test: …`. Imports carry no level notes. The gate reads each imported file's own header.

LOD 0 needs no file. It is the one sentence that names the screens, kept in the architecture spec.

## Three kinds of code

**Core** is a business rule, written as a pure function in a `*.core.ts` file. To decide whether a function is core, ask whether a product owner could write a row of its test table in their own words. "Two tasks picked, a file alone, and the upload can't be confirmed: the update fails and asks the user to check a task" is such a row, so the function deciding it is core. Nobody writes a row for "the request carries every picked id", so the function that builds the request isn't core.

A core function must be pure. It takes data and returns data, and uses no UI framework, network, storage, clock or randomness. An expected outcome, such as "the save was refused", comes back as a value and is never thrown. Being pure doesn't make a function core, though. A rule must be pure so it can be tested as a table, but plenty of pure code is not a rule.

**Shell** holds the effects: UI state and hooks, network calls, uploads, navigation, notifications. A shell runs effects in order and acts on the results the rules return. It turns every expected transport result into data that claims only what the client knows: a refusal becomes `{ kind: 'refused', message }`, and no response or a server error becomes `{ kind: 'unconfirmed' }`, because the save may or may not have landed. Anything unexpected is a bug, so the shell rethrows it and never turns it into an outcome. It may also skip an effect that a rule says not to run. It makes no business decision of its own.

**Plain** is everything else: request mappers, wording, types and arithmetic. Plain code sits beside the code that uses it and carries no suffix, because nobody needs to find it from a spec.

The split between pure rules and the effects that run them is the pattern called *functional core, imperative shell* (FCIS). It gives the architecture the second half of its name.

A feature with both rules and effects splits into **two halves at the same level**, `bulk-update.core.ts` and `bulk-update.ts`. Both answer "what happens when I bulk-update?". A feature has one core file, which holds every rule it has. It may have several shells when they do different jobs, such as a hook holding the staged edit and a function running the update. The shell that runs effects is a sandwich that alternates rule and effect, with one visible path per kind of input:

```ts
if (edit.kind === 'file-only') {
  const uploaded = await effects.uploadFile(draftFileUpload(edit.file, edit.tasks))
  return decideFileOnlyOutcome(edit, uploaded)                           // rule: what the user is told
}
const saved = await effects.postBulkUpdate(draftUpdateRequest(edit.tasks, edit.changes))
const upload = planUploadAfterSave(edit, saved)                         // rule: the file goes only after a save
const uploaded = upload ? await effects.uploadFile(upload) : null
return decideChangesOutcome(edit, saved, uploaded)                      // rule: what the user is told
```

Whether the second effect runs is a rule, so a rule sits between the two effects. Each outcome rule takes only the results its own path produces. `effects` is a parameter that defaults to the live implementation, and a test passes a plain object in its place.

Screens are always shell. Kit can be shell (an endpoint factory) or plain (page arithmetic). Kit is never core, because kit knows no business.

## Specs name the rules

The spec that owns a feature has a rules table. Each row gives a rule in the product owner's words, the core function that decides it, and the test that proves it:

| Rule | Decided by | Proved by |
|---|---|---|
| A refused save sends nothing more. | `planUploadAfterSave` | `bulk-update.core.test.ts > planUploadAfterSave > a refused save: nothing more goes` |
| A refused save fails the update in the server's words. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > a refused save` |

Each row holds one rule, and one function decides it. A function may decide several rules. The proving test row is cited by its full name, `file > describe > row`, so a gate can check that it exists.

The link runs both ways. Every rule names a function, and every exported core function appears in a rule. A rule with no function hasn't been built. A core function with no rule is plain code wearing the suffix, or a rule nobody has written down.

## Naming

Every function is named as a verb and its object, so each call reads as one clause of its caller's story. The verb also says whether calling the function runs an effect.

| Kind | Verbs | Examples |
|---|---|---|
| **Works something out** and returns it, with no effect: core and plain | `decide`, `plan`, `draft`, `count`, `list`, `find`, `compose`, `clamp`, `copy`, and `is`, `has`, `can` for questions | `decideReadyEdit`, `planUploadAfterSave`, `draftUpdateRequest`, `composeUpdatedMessage`, `hasChanges` |
| **Runs an effect**: shell | `apply`, `post`, `upload`, `submit`, `save`, `load`, `reload`, `show`, `navigate`, `set`, and `use` for hooks | `applyBulkUpdate`, `postBulkUpdate`, `uploadFile`, `notify.showSuccess` |

Each working-out verb promises a kind of result:
- **`decide`** returns a rule's verdict.
- **`plan`** returns the effects to run.
- **`draft`** returns something to send that hasn't been sent.
- **`count`, `list` and `find`** return how many, which ones, or the ones that match.
- **`compose`** returns words for the user.
- **`copy`** returns a changed copy and leaves the original alone.

Two kinds of name break the rule:
- **A noun alone**, like `bulkUpdateOutcome`, drops the verb, so the story reads "outcome" where it should read "decide the outcome".
- **An effect verb on a pure function**, like `uploadAfterSave`, or a verb that promises neither, like `buildX` or `processX`, makes the reader open the function to find out whether it runs an effect.

A method called on a subject already reads as a clause, `viewer.can(permission)`, `picked.clear()` or `list.reload()`, so it takes a bare verb. Components keep the UI framework's noun names, and event props keep `on…`.

## Placing a change

1. **Write the rule first, if there is one.** Ask whether a product owner would state the change as a rule. If so, add a row to the owning spec's rules table, then add the case as a row in the core function's test table. Watch it fail, then change the core function. A new rule that has no function yet gets a new function in the feature's `.core.ts`, named with a working-out verb.
2. **Then the effect, if there is one.** A new effect goes in the shell's effects object, and the sandwich calls it where a rule says it should run.
3. **Anything else is plain.** Put it beside its caller.
4. **Choose the level by vocabulary.** If the file talks about screens and actions, it is LOD 1. If it talks about business steps, it is LOD 2. If it talks about requests and rows, it is LOD 3. A file with no business words in it is kit.

A fix works the same way. Find the spec row that the bug breaks, or add the one it shows is missing, and fix the function that row names.

## Tests

Each kind of code gets the cheapest test that proves it. `fast-tests` covers the general playbook.

| Kind | Test | Mocks |
|---|---|---|
| Core | a table per function, run in a plain node environment; every rule in the spec cites a named row, and every row proves a rule the spec names | none |
| Shell sequence | on every path, the effect order and the outcome it leads to, with a fake `effects` object passed in, so a shell that ignores an effect's result fails | none |
| Live effects | the translation from transport to data | the transport only, in one file |
| Plain | only where it branches | none |
| Hooks with no branch of their own | none: they wire kit to core, and both are tested elsewhere | — |
| Screens | a thin render with their features stubbed: which outcome shows what | the features, and the kit effects they show through |
| Kit | once, in the kit | its own dependency |

Some tests become unnecessary because of how the code is shaped. A block with no branch gets no test, because its types cover the wiring. A request schema shared by the route and the client removes drift tests. A discriminated union makes impossible states impossible to construct, so nothing needs to test that they don't happen. In the example, `ReadyEdit` is branded so only the rule `decideReadyEdit` can build one, and the compiler refuses a bulk update with nothing to apply. Anything that needs mocking is an effect, so within a feature only the live effects file mocks. Screens stub whole features and the kit effects they show through, and kit mocks only its own dependency.

## Gates

Groundwork ships none of these checks. A repo writes each one it can as its own groundwork rule (`specs/RULES.md`), with fixtures, usually a `command` rule that runs a lint or a short script. Until a repo has a gate, review holds that part of the shape.

- **Header.** The first line of every source and test file names its level, and core or shell where it is one.
- **Imports.** A file imports from one level down, its own level, or kit. Type-only imports of the domain's nouns, such as `Task`, may come from any level, since they add no behavior. A test imports what it tests, the modules it stubs and their types, and fixtures from its own level or the level below.
- **Purity.** A `*.core.ts` file imports no UI framework, network, storage or effects module, reads no clock or randomness, and throws nothing. A lint rule can check the core file's own imports. A plain module it imports could still reach an effect, which takes a reachability check such as dependency-cruiser's.
- **Core names.** Every function in a `*.core.ts` file starts with a working-out verb.
- **Spec link.** The exported functions of every core file match the "Decided by" columns of the specs, both ways, and every cited test row exists.
- **Kit words.** Kit files contain no business vocabulary.

No gate can prove that a shell decides nothing. Look for a shell `if` that reads something other than a rule's result, a transport result or UI state.

## Converting existing code

Convert one feature at a time and freeze behavior while you do. The existing tests stay green, and no rule changes meaning during the move.

1. Write the feature's rules table from what the code does today.
2. Move each rule into the feature's `.core.ts`, renaming as you go, and turn its existing tests into rows.
3. Pull the effects into an `effects` object and reduce the feature to its sandwich.
4. Add the header lines, and point the screen at the feature.

Pure modules that already exist sort by the product-owner test: a module of rules gets the suffix and a spec row, and a module of wording or mapping stays plain.

**Code that won't fit goes in the misfits log**, not into a bent rule. Keep a `misfits/` folder with one file per misfit. Each file gives the code's path, the rule it breaks, why the obvious move fails, and the refactor that would make it fit. Two shapes come up often:

- **A derived value needs state of its own.** For example, clamping a remembered page needs a total that only the query returns.
- **A rule hides in UI state.** For example, a "last derived value" ref decides whether a field was edited by hand.

A record in the log is the flag that the code needs refactoring. The change that makes the code fit deletes the record.

## Checks

- **Cover test.** Read only the feature's `decide…` function. Can you say what the user sees for every mix of inputs and results?
- **Spec test.** Read only the rules table. Does each rule name its function and test, and is a rule you'd expect missing?
- **Name test.** Read a block's calls aloud. Does each read as a clause, with every effect verb changing something and every working-out verb only returning something?
- **Shell test.** Does every `if` in a shell read a rule's result, a transport result or UI state, and nothing else?
- **Level test.** Cover a file's header line. Could you name its level from its words alone?
