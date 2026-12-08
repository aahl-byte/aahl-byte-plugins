# Worked example: bulk-updating tasks

This folder follows one feature of a made-up task tracker from its screen down to its rules, its effects and its tests, one file per source file. It is pseudo-code in TypeScript shape and doesn't compile. A few files are left out:
- **Kit:** imports from `@/lib/kit/…` stand for whatever kit a real project has.
- **Screen parts:** `BulkUpdateForm` and `ApplyBar` are LOD 1 parts. `ApplyBar` shows a disabled Apply button when its `onApply` is null.
- **The route's schema:** `@/app/api/tasks/bulk-update/schema` is LOD 3 plain code. It holds the request and result schemas the route validates with.

**LOD 0 · App.** Teams plan work on a board and close it out. Three screens carry that work: the Board, the Task page and Reports.

On the Board, a user picks several tasks, stages one edit for all of them (a status, an assignee, a note), can attach a file, and presses Apply.

## Read in this order

| LOD | Kind | File | What it answers |
|---|---|---|---|
| 1 Screen | shell | [`app/board/BulkUpdatePanel.tsx`](app/board/BulkUpdatePanel.tsx) | what the panel shows, and what Apply runs |
| 2 Feature | shell | [`bulk-update.ts`](lib/tasks/bulk-update/bulk-update.ts) | the order Apply's effects run in |
| 2 Feature | core | [`bulk-update.core.ts`](lib/tasks/bulk-update/bulk-update.core.ts) | every rule: which tasks, when Apply is ready, whether the file goes, what the user is told |
| 2 Feature | shell | [`use-staged-edit.ts`](lib/tasks/bulk-update/use-staged-edit.ts) | the form and file the user has staged |
| 3 Step | plain | [`request.ts`](lib/tasks/bulk-update/request.ts), [`messages.ts`](lib/tasks/bulk-update/messages.ts), [`types.ts`](lib/tasks/types.ts) | what gets sent and what comes back, the words the user sees, the task rows |
| 3 Step | shell | [`effects.ts`](lib/tasks/bulk-update/effects.ts), [`endpoint.ts`](lib/tasks/bulk-update/endpoint.ts) | the live save and upload turned into data, and the typed route they call |
| | spec | [`specs/TASKS.md`](specs/TASKS.md) | each rule, the function that decides it, the test row that proves it |
| | misfit | [`misfits/board-page-clamp.md`](misfits/board-page-clamp.md) | a piece of the Board that doesn't fit yet, and what would make it fit |

Folders don't set levels. A file's level comes from its words, and its first line says what level it is. This layout is one choice among many.

## What to notice

**Nothing to apply can't reach the feature.** `applyBulkUpdate` takes a `ReadyEdit`, and `ReadyEdit` is branded, so only the rule `decideReadyEdit` can build one. The compiler then refuses any call that hasn't been through the rule, such as one with nothing staged or with every task archived. The screen reads the same rule's result to switch Apply on.

**The feature has two paths, and each one shows its story.** A file alone is uploaded and judged by `decideFileOnlyOutcome`. Changes are posted, then `planUploadAfterSave` decides whether the file follows, and `decideChangesOutcome` judges the result. Each outcome rule takes only the results its own path produces. `effects` defaults to `liveEffects`, and the shell test passes a fake in its place.

**Failures are data, and the data claims only what the client knows.** Both live effects read their response the same way. A refusal becomes `refused` with the server's words. No response and a server error both become `unconfirmed`, because the send may or may not have landed. The rules word an unconfirmed result as "check before trying again", and never as "nothing changed". Anything else, such as a `TypeError`, is a bug, so it is thrown and never turned into an outcome.

**The server enforces its own rules.** The request carries the tasks and the changes. The route takes the actor from the session and refuses archived tasks itself, so a client that sends a forged identity or a stale task gets nowhere. The client's rules decide only what to send and what to tell the user, and the success message reports the count the server returned.

**The screen reads only decided values and UI state.** Its UI state is one union, editing, submitting or failed, so it can't be submitting and showing an error at once. Apply is on when the rule says an edit is ready and no update is in flight, and the panel can't close mid-update, so a failure always has somewhere to show. A bug hands the panel back and still propagates to the error reporter. The panel switches over every outcome kind and ends with `assertNever`, so a new kind of outcome won't compile until the screen handles it.

**One feature has one core file, and every rule in it has one row.** Each exported function in `bulk-update.core.ts` decides the rules its spec rows name, and each row cites the test row of the function that decides it, so the row fails if that function breaks the rule. The helpers `hasChanges`, `decideSkippedMention` and `composeFileWarning` stay private, because the rules they serve are proved through the exported function that uses them. A gate can check that every cited row exists and that every exported function appears in the spec.

**Plain code holds no rules.** Which tasks get the update is decided in `decideReadyEdit`, so `draftUpdateRequest` and `draftFileUpload` only turn the tasks they're given into a request. Whether a message mentions skipped tasks or a file is decided in core. The `compose…` functions only put words around the facts they're given. The request type is the route's own, inferred from the schema the route validates with, so the client and the route can't drift apart.

**Tests follow the kind of code:**

| File | Test | Mocks |
|---|---|---|
| `bulk-update.core.ts` | a table per function; every row proves a rule, and the outcome tables assert the full text the user sees | none |
| `bulk-update.ts` | on every path, the order of effects and the outcome they lead to, with fake effects | none |
| `effects.ts` | each transport result of both effects turned into data, and a bug thrown | the endpoint and the upload |
| `messages.ts` | wording that branches, for one task and for several | none |
| `BulkUpdatePanel.tsx` | Apply's state, which outcome shows what, and recovery from a bug | the features and the notify kit |
| `use-staged-edit.ts` | none: it has no branch of its own | none |

The fixtures are plain data. Their functions follow the naming rule like any other function, and every edit they hand a test is built through the real `decideReadyEdit`. The live-effects test builds its own data, so a Step-level test never imports from a Feature.
