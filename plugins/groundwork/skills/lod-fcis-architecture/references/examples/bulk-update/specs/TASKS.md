# Tasks (excerpt)

The section of the tasks spec that holds the bulk update's rules. Each row names the core function that decides the rule and the test that proves it.

## Bulk update

### Bulk update rules

| Rule | Decided by | Proved by |
|---|---|---|
| Apply stays off until something is staged. An attached file counts. | `isReadyToApply` | `staged-edit.core.test.ts` > isReadyToApply |
| A file alone posts no changes, and still attaches to every picked task. | `hasChanges`, `planBulkUpdate` | `bulk-update.core.test.ts` > planBulkUpdate |
| A refused save sends nothing more. | `decideUploadAfterSave` | `bulk-update.core.test.ts` > decideUploadAfterSave |
| A refused save fails the update in the server's words. | `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` > decideBulkUpdateOutcome |
| Changes saved but the file not attached: the update succeeds and warns about the file on its own. | `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` > decideBulkUpdateOutcome |
| A file-only submit whose upload fails fails, and claims no change. | `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` > decideBulkUpdateOutcome |
| An archived task takes no new assignee. When the assignee is the only change, archived tasks don't count as updated. | `countUpdatedTasks` | `bulk-update.core.test.ts` > countUpdatedTasks |
