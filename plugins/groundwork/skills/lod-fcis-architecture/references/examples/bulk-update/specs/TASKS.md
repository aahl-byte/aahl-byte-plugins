# Tasks (excerpt)

The section of the tasks spec that holds the bulk update's rules. Each row is one rule in the product owner's words, the core function that decides it, and the test row that proves it, cited as `file > describe > row`.

## Bulk update

The route enforces its own rules as well: it takes the actor from the session and refuses archived tasks, whatever the client sends. The rules below decide what the client sends and what the user is told.

### Bulk update rules

| Rule | Decided by | Proved by |
|---|---|---|
| Archived tasks are left out of a bulk update. | `decideReadyEdit` | `bulk-update.core.test.ts > decideReadyEdit > some picked tasks archived` |
| Apply stays off until something is staged. | `decideReadyEdit` | `bulk-update.core.test.ts > decideReadyEdit > nothing staged` |
| A field left unset is not a change. | `decideReadyEdit` | `bulk-update.core.test.ts > decideReadyEdit > fields left unset` |
| An attached file counts as something staged. | `decideReadyEdit` | `bulk-update.core.test.ts > decideReadyEdit > a file alone` |
| Apply stays off when every picked task is archived. | `decideReadyEdit` | `bulk-update.core.test.ts > decideReadyEdit > every picked task archived` |
| The staged file goes once the changes are saved. | `planUploadAfterSave` | `bulk-update.core.test.ts > planUploadAfterSave > saved changes: the file goes, linked to every task` |
| The file is attached to every task in the update. | `planUploadAfterSave` | `bulk-update.core.test.ts > planUploadAfterSave > saved changes: the file goes, linked to every task` |
| A refused save sends nothing more. | `planUploadAfterSave` | `bulk-update.core.test.ts > planUploadAfterSave > a refused save: nothing more goes` |
| A save that can't be confirmed sends nothing more. | `planUploadAfterSave` | `bulk-update.core.test.ts > planUploadAfterSave > an unconfirmed save: nothing more goes` |
| A refused save fails the update in the server's words. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > a refused save` |
| A save that can't be confirmed fails the update and asks the user to check the board. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > an unconfirmed save` |
| A save that updated no tasks fails and asks the user to check the board. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > the server updated none` |
| Saved changes succeed with the number of tasks the server updated. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > the server updated fewer than sent` |
| A success names the file once it is attached. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > file attached` |
| Saved changes stand when the file doesn't attach. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > file refused` |
| A refused file gets a warning in the server's words. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > file refused` |
| A file that may not have attached gets a warning to check a task. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > file unconfirmed` |
| A success says how many archived tasks were skipped, when any were. | `decideChangesOutcome` | `bulk-update.core.test.ts > decideChangesOutcome > archived tasks skipped` |
| A file alone that attaches succeeds for every task in the update. | `decideFileOnlyOutcome` | `bulk-update.core.test.ts > decideFileOnlyOutcome > attached` |
| A file alone that is refused fails in the server's words. | `decideFileOnlyOutcome` | `bulk-update.core.test.ts > decideFileOnlyOutcome > refused` |
| A file alone that may not have attached fails, and asks the user to check a task. | `decideFileOnlyOutcome` | `bulk-update.core.test.ts > decideFileOnlyOutcome > unconfirmed` |
| A file alone says how many archived tasks were skipped, when any were. | `decideFileOnlyOutcome` | `bulk-update.core.test.ts > decideFileOnlyOutcome > archived tasks skipped` |
