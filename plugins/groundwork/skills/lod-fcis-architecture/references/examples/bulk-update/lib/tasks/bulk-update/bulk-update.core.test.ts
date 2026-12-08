// LOD 2 | Feature | core test: the bulk update rules. Every row proves a rule in TASKS.md, which cites it by name.

import { decideChangesOutcome, decideFileOnlyOutcome, decideReadyEdit, planUploadAfterSave } from './bulk-update.core'
import {
  archivedTask,
  attached,
  draftChangesEdit,
  draftFileOnlyEdit,
  markDone,
  picked,
  pickedWithArchived,
  refused,
  report,
  saveUnconfirmed,
  savedNone,
  savedOne,
  savedTwo,
  uploadRefused,
  uploadUnconfirmed,
} from './bulk-update.fixtures'

describe('decideReadyEdit', () => {
  it.each([
    ['nothing staged', {}, null, picked, null],
    ['fields left unset', { status: undefined }, null, picked, null],
    ['a change', markDone, null, picked, { kind: 'changes', changes: markDone, file: null }],
    ['a change and a file', markDone, report, picked, { kind: 'changes', changes: markDone, file: report }],
    ['a file alone', {}, report, picked, { kind: 'file-only', file: report }],
    ['every picked task archived', markDone, null, [archivedTask], null],
    ['some picked tasks archived', markDone, null, pickedWithArchived, { tasks: picked, skipped: 1 }],
  ])('%s', (_name, changes, file, tasks, ready) => {
    const edit = decideReadyEdit({ changes, file }, tasks)

    expect(edit).toEqual(ready === null ? null : expect.objectContaining(ready))
  })
})

describe('planUploadAfterSave', () => {
  it('saved changes: the file goes, linked to every task', () => {
    expect(planUploadAfterSave(draftChangesEdit(report), savedTwo)).toEqual({
      file: report,
      links: [{ kind: 'task', id: 1 }, { kind: 'task', id: 2 }],
    })
  })

  it.each([
    ['a refused save', report, refused],
    ['an unconfirmed save', report, saveUnconfirmed],
    ['saved changes with no file', null, savedTwo],
  ])('%s: nothing more goes', (_name, file, saved) => {
    expect(planUploadAfterSave(draftChangesEdit(file), saved)).toBeNull()
  })
})

describe('decideChangesOutcome', () => {
  it.each([
    { name: 'a refused save', file: report, saved: refused, uploaded: null,
      outcome: { kind: 'failed', message: 'Not allowed' } },
    { name: 'an unconfirmed save', file: report, saved: saveUnconfirmed, uploaded: null,
      outcome: { kind: 'failed', message: "The update couldn't be confirmed. Refresh the board to see what changed before trying again." } },
    { name: 'the server updated none', file: null, saved: savedNone, uploaded: null,
      outcome: { kind: 'failed', message: 'No tasks were updated. Refresh the board to see their current state.' } },
    { name: 'the server updated fewer than sent', file: null, saved: savedOne, uploaded: null,
      outcome: { kind: 'landed', updated: 1, message: 'Updated 1 task', warning: null } },
    { name: 'file attached', file: report, saved: savedTwo, uploaded: attached,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks, attached report.pdf', warning: null } },
    { name: 'file refused', file: report, saved: savedTwo, uploaded: uploadRefused,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks',
        warning: "The changes were saved, but report.pdf wasn't attached: Files over 10 MB are not accepted" } },
    { name: 'file unconfirmed', file: report, saved: savedTwo, uploaded: uploadUnconfirmed,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks',
        warning: 'The changes were saved, but report.pdf may not have attached. Check a task before attaching it again.' } },
    { name: 'archived tasks skipped', file: null, tasks: pickedWithArchived, saved: savedTwo, uploaded: null,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks, skipped 1 archived', warning: null } },
  ])('$name', ({ file, tasks, saved, uploaded, outcome }) => {
    expect(decideChangesOutcome(draftChangesEdit(file, tasks), saved, uploaded)).toEqual(outcome)
  })
})

describe('decideFileOnlyOutcome', () => {
  it.each([
    { name: 'attached', tasks: picked, uploaded: attached,
      outcome: { kind: 'landed', updated: 2, message: 'Attached report.pdf to 2 tasks', warning: null } },
    { name: 'refused', tasks: picked, uploaded: uploadRefused,
      outcome: { kind: 'failed', message: 'Files over 10 MB are not accepted' } },
    { name: 'unconfirmed', tasks: picked, uploaded: uploadUnconfirmed,
      outcome: { kind: 'failed', message: 'report.pdf may not have attached to the 2 tasks. Check a task before attaching it again.' } },
    { name: 'archived tasks skipped', tasks: pickedWithArchived, uploaded: attached,
      outcome: { kind: 'landed', updated: 2, message: 'Attached report.pdf to 2 tasks, skipped 1 archived', warning: null } },
  ])('$name', ({ tasks, uploaded, outcome }) => {
    expect(decideFileOnlyOutcome(draftFileOnlyEdit(tasks), uploaded)).toEqual(outcome)
  })
})
