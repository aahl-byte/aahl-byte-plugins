# Worked example: bulk-updating tasks

This folder follows one feature of a made-up task tracker from its screen down to its rules, its effects and its tests, one file per source file. It is pseudo-code in TypeScript shape. It doesn't compile, and imports from `@/lib/kit/…` stand for whatever kit a real project has.

**LOD 0 · App.** Teams plan work on a board and close it out. Three screens carry that work: the Board, the Task page and Reports.

On the Board, a user picks several tasks, stages one edit for all of them (a status, an assignee, a note), can attach a file, and presses Apply.

## Read in this order

| LOD | Kind | File | What it answers |
|---|---|---|---|
| 1 Screen | shell | [`app/board/BulkUpdatePanel.tsx`](app/board/BulkUpdatePanel.tsx) | what the panel shows, and what Apply runs |
| 2 Feature | shell | [`bulk-update.ts`](lib/tasks/bulk-update/bulk-update.ts) | the order Apply's effects run in |
| 2 Feature | core | [`bulk-update.core.ts`](lib/tasks/bulk-update/bulk-update.core.ts) | what Apply sends, every outcome it can come to, and how many tasks it reached |
| 2 Feature | shell | [`use-staged-edit.ts`](lib/tasks/bulk-update/use-staged-edit.ts) | the form and file the user has staged |
| 2 Feature | core | [`staged-edit.core.ts`](lib/tasks/bulk-update/staged-edit.core.ts) | when a staged edit can be applied |
| 3 Step | plain | [`request.ts`](lib/tasks/bulk-update/request.ts), [`messages.ts`](lib/tasks/bulk-update/messages.ts), [`endpoint.ts`](lib/tasks/bulk-update/endpoint.ts) | what gets sent, the words the user sees, the typed route |
| 3 Step | shell | [`effects.ts`](lib/tasks/bulk-update/effects.ts) | the live save and upload, turned into data |
| | spec | [`specs/TASKS.md`](specs/TASKS.md) | each rule, the function that decides it, the test that proves it |
| | misfit | [`misfits/board-page-clamp.md`](misfits/board-page-clamp.md) | a piece of the Board that doesn't fit yet, and what would make it fit |

Folders don't set levels. A file's level comes from its words, and its first line says what level it is. This layout is one choice among many.

## What to notice

**The screen reads only decided values.** Every condition in `BulkUpdatePanel` reads a value a rule has already decided. `edit.ready` comes from `isReadyToApply`, `user.canAttachFiles` from the user's rules, and `outcome` from `decideBulkUpdateOutcome`. The screen names what it shows and which feature Apply runs, and works nothing out itself.

**The feature is a sandwich.** Read aloud, `applyBulkUpdate` says: plan the update, post it, decide whether the upload still goes, upload the file, decide the outcome. Only `post` and `upload` change anything. `effects` defaults to `liveEffects`, and the shell test passes a fake in its place.

**Each rule has one row and one function.** `decideUploadAfterSave` and `decideBulkUpdateOutcome` both read `saved.refused`, but they decide different rules: one that nothing more is sent, the other that the update fails in the server's words. The spec gives each rule its own row.

**Only rules are exported from core.** `countArchivedTasks` and `isAssigneeTheOnlyChange` count and compare for `planBulkUpdate` and decide nothing on their own. They stay private, so they need no spec row. Every exported core function appears in [`specs/TASKS.md`](specs/TASKS.md), and every row there points at a test that exists.

**Plain code carries no suffix.** Nobody would write a spec row for `draftUpdateRequest` or `composeSuccessMessage`, so they live in plain files beside the feature. `endpoint.ts` names a business route, so it sits at LOD 3 beside the feature. Only the generic `defineEndpoint` it calls is kit.

**Tests follow the kind of code.** The core tests are tables with no mocks, one row per case the spec names, and they run the real wording functions, so they assert the text the user sees. The shell test checks the order of effects with a fake `effects` object. Hooks with no branch of their own, such as `useStagedEdit`, get no test. The fixtures are plain data, and the two fixture functions, `draftStagedEdit` and `planUpdate`, follow the naming rule like any other function.
