# Worked example: bulk-updating tasks

This is one feature of a made-up task tracker, followed from the screen down to its rules and its tests. It is pseudo-code in TypeScript shape and doesn't compile.

**LOD 0 · App.** Teams plan work on a board and close it out. Three screens carry that work: the Board, the Task page and Reports.

On the Board, a user picks several tasks, stages one edit for all of them (a status, an assignee, a note) and can attach a file. Then they press Apply.

## LOD 1 · Screen · shell: the panel

```ts
// LOD 1 · Screen · shell: the Bulk update panel, where a user stages one edit for every picked task and applies it.

export function BulkUpdatePanel({ picked, user, onClose, onApplied }) {
  const edit = useStagedEdit(picked)                                   // LOD 2 shell
  const notify = useNotify()                                           // LOD 4 kit
  const [error, setError] = useState(null)

  async function submitBulkUpdate() {
    const outcome = await applyBulkUpdate(edit.staged, picked, user)  // LOD 2 shell
    if (outcome.kind === 'failed') return setError(outcome.message)
    notify.showSuccess(outcome.message)
    if (outcome.warning) notify.showStickyWarning(outcome.warning)
    onClose()
    onApplied(outcome.updated)
  }

  return (
    <Modal title={`Bulk update (${picked.length})`} onClose={onClose}>
      <BulkUpdateForm edit={edit} />
      {user.canAttachFiles && <FileField file={edit.staged.file} onAttach={edit.attach} />}
      <ApplyBar error={error} canApply={edit.blockers.length === 0} onApply={submitBulkUpdate} />
    </Modal>
  )
}
```

The screen names what it shows and which feature Apply runs. It branches on the outcome the feature returns, and it never works out what the outcome should be.

## LOD 2 · Feature · shell: the sandwich

```ts
// LOD 2 · Feature · shell: applying a bulk update. Plan it, post it, decide the upload, upload, decide the outcome.

export async function applyBulkUpdate(staged, picked, user, effects = liveEffects) {
  const plan = planBulkUpdate(staged, picked, user)
  const saved = plan.request ? await effects.postBulkUpdate(plan.request) : null
  const upload = decideUploadAfterSave(plan, saved)
  const uploaded = upload ? await effects.uploadFile(upload) : null
  return decideBulkUpdateOutcome(plan, saved, uploaded)
}
```

Read aloud, the function says: plan the update, post it, decide whether the upload still goes, upload the file, decide the outcome. Only `post` and `upload` change anything.

## LOD 2 · Feature · core: the rules

```ts
// LOD 2 · Feature · core: the rules for bulk-updating tasks. Spec: TASKS.md › Bulk update rules.

export function planBulkUpdate(staged, picked, user): BulkUpdatePlan {
  return {
    // The server refuses an empty change set, so a file alone posts nothing.
    request: hasChanges(staged) ? draftUpdateRequest(picked, staged.changes, user) : null,
    upload: staged.file ? draftFileUpload(staged.file, picked, user) : null,
    taskCount: picked.length,
    archivedCount: countArchivedTasks(picked),
    assigneeIsTheOnlyChange: isAssigneeTheOnlyChange(staged.changes),
  }
}

export function decideUploadAfterSave(plan, saved): FileUpload | null {
  if (saved?.refused) return null
  return plan.upload
}

export function decideBulkUpdateOutcome(plan, saved, uploaded): BulkUpdateOutcome {
  if (saved?.refused) return { kind: 'failed', message: saved.message }

  const missedFile = uploaded && !uploaded.attached ? uploaded.fileName : null
  // When the file was the whole submit, nothing landed, so its failure fails the update.
  if (missedFile && !plan.request) return { kind: 'failed', message: composeFileOnlyFailure(missedFile, plan.taskCount) }

  const updated = countUpdatedTasks(plan, saved)
  return {
    kind: 'landed',
    updated,
    message: composeSuccessMessage(updated, uploaded),
    // The changes were saved by their own call, so a failed upload warns beside the success and undoes nothing.
    warning: missedFile ? composeFileNotAttachedWarning(missedFile, updated) : null,
  }
}

/** An archived task takes no new assignee, so when the assignee is the only change, archived tasks weren't updated. */
export function countUpdatedTasks(plan, saved): number {
  if (!saved) return plan.taskCount
  if (plan.assigneeIsTheOnlyChange) return Math.max(0, saved.updated - plan.archivedCount)
  return saved.updated
}
```

Every branch here is a rule a product owner would state, and each one sits on its own line.

## LOD 3 · Step · plain: what gets sent

```ts
// LOD 3 · Step: what a bulk update sends, and what each send can come back as.

export type SaveResult = { refused: true; message: string } | { refused: false; updated: number }
export type UploadResult = { attached: boolean; fileName: string }

export function draftUpdateRequest(picked, changes, user): UpdateRequest {
  return { taskIds: picked.map((task) => task.id), changes, actorId: user.id }
}

export function draftFileUpload(file, picked, user): FileUpload {
  return { file, links: picked.map((task) => ({ kind: 'task', id: task.id })), uploader: user.email }
}
```

Nobody would write a spec row for these, so they are plain and carry no suffix.

## LOD 3 · Step · shell: the effects

```ts
// LOD 3 · Step · shell: the two effects of a bulk update. Each turns its transport into data and decides nothing.

export const liveEffects: BulkUpdateEffects = {
  async postBulkUpdate(request) {
    const response = await bulkUpdateEndpoint.post(request)
    if (!response.ok) return { refused: true, message: response.error.message }
    return { refused: false, updated: response.data.updated }
  },

  async uploadFile({ file, links, uploader }) {
    try {
      await uploads.send(file, { links, uploader })
      return { attached: true, fileName: file.name }
    } catch {
      return { attached: false, fileName: file.name }
    }
  },
}
```

## The spec's rules table

```md
### Bulk update rules

| Rule | Decided by | Proved by |
|---|---|---|
| A file alone posts no changes. It still attaches to every picked task. | `planBulkUpdate`, `countUpdatedTasks` | `bulk-update.core.test.ts` › planBulkUpdate |
| A refused save sends nothing more, and the update fails in the server's words. | `decideUploadAfterSave`, `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` › decideBulkUpdateOutcome |
| Changes saved but the file not attached: the update succeeds and warns about the file on its own. | `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` › decideBulkUpdateOutcome |
| A file-only submit whose upload fails fails, and claims no change. | `decideBulkUpdateOutcome` | `bulk-update.core.test.ts` › decideBulkUpdateOutcome |
| An archived task takes no new assignee. When the assignee is the only change, archived tasks don't count as updated. | `countUpdatedTasks` | `bulk-update.core.test.ts` › countUpdatedTasks |
```

## The core test: one row per case

```ts
// LOD 2 · Feature · core test: the bulk update rules, one row per case the spec names.

describe('decideBulkUpdateOutcome', () => {
  it.each([
    { name: 'save refused: fails in the server’s words',
      changes: status, file: report, saved: refused, uploaded: null,
      outcome: { kind: 'failed', message: 'Not allowed' } },
    { name: 'changes saved, file attached: lands and names the file',
      changes: status, file: report, saved: savedAll, uploaded: attached,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks · attached report.pdf', warning: null } },
    { name: 'changes saved, file not attached: lands and warns about the file on its own',
      changes: status, file: report, saved: savedAll, uploaded: missed,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks', warning: expect.stringContaining('report.pdf') } },
    { name: 'a file alone, not attached: fails and claims no change',
      changes: {}, file: report, saved: null, uploaded: missed,
      outcome: { kind: 'failed', message: expect.stringContaining('nothing changed') } },
  ])('$name', ({ changes, file, saved, uploaded, outcome }) => {
    expect(decideBulkUpdateOutcome(plan(changes, file), saved, uploaded)).toEqual(outcome)
  })
})
```

No mocks. The real wording functions run, so the test asserts the text the user will see.

## The shell test: the order, with fake effects

```ts
// LOD 2 · Feature · shell test: the order the effects run in, with a fake effects object passed in.

it('a refused save sends no upload', async () => {
  const calls = []
  const effects = {
    postBulkUpdate: async () => (calls.push('post'), refused),
    uploadFile: async () => (calls.push('upload'), attached),
  }

  await applyBulkUpdate(staged(status, report), picked, user, effects)

  expect(calls).toEqual(['post'])
})
```

## A misfit record

```md
<!-- misfits/board-page-clamp.md -->
# The Board clamps its page during render

- **Code:** `useBoardTasks` sets the page while rendering, to pull a remembered page back from past the end.
- **Breaks:** a shell may not work out a value and write it back. The clamp is a rule.
- **Why the obvious move fails:** `decideShownPage` needs the total, and only the query that uses the page returns the total.
- **Fits after:** the list endpoint returns the clamped page with the rows, so the server decides and the shell only shows.
```
