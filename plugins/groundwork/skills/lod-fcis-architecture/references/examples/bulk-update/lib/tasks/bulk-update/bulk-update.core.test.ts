// LOD 2 | Feature | core test: the bulk update rules, one row per case the spec names.

import { countUpdatedTasks, decideBulkUpdateOutcome, decideUploadAfterSave } from './bulk-update.core'
import { assignee, attached, missed, planUpdate, refused, report, savedAll, status } from './bulk-update.fixtures'

describe('planBulkUpdate', () => {
  it.each([
    ['changes and a file: posts the changes and uploads the file', status, report, true, true],
    ['changes alone: posts them and uploads nothing', status, null, true, false],
    ['a file alone: posts nothing and uploads the file', {}, report, false, true],
  ])('%s', (_name, changes, file, posts, uploads) => {
    const plan = planUpdate(changes, file)

    expect(plan.request !== null).toBe(posts)
    expect(plan.upload !== null).toBe(uploads)
  })
})

describe('decideUploadAfterSave', () => {
  it.each([
    ['a refused save sends no upload', refused, null],
    ['a saved change lets the upload go', savedAll, 'planned'],
    ['nothing posted lets the upload go', null, 'planned'],
  ])('%s', (_name, saved, upload) => {
    const plan = planUpdate(status, report)

    expect(decideUploadAfterSave(plan, saved)).toBe(upload === 'planned' ? plan.upload : null)
  })
})

describe('decideBulkUpdateOutcome', () => {
  it.each([
    { name: "save refused: fails in the server's words",
      changes: status, file: report, saved: refused, uploaded: null,
      outcome: { kind: 'failed', message: 'Not allowed' } },
    { name: 'changes saved, file attached: lands and names the file',
      changes: status, file: report, saved: savedAll, uploaded: attached,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks, attached report.pdf', warning: null } },
    { name: 'changes saved, file not attached: lands and warns about the file on its own',
      changes: status, file: report, saved: savedAll, uploaded: missed,
      outcome: { kind: 'landed', updated: 2, message: 'Updated 2 tasks', warning: expect.stringContaining('report.pdf') } },
    { name: 'a file alone, not attached: fails and claims no change',
      changes: {}, file: report, saved: null, uploaded: missed,
      outcome: { kind: 'failed', message: expect.stringContaining('nothing changed') } },
  ])('$name', ({ changes, file, saved, uploaded, outcome }) => {
    expect(decideBulkUpdateOutcome(planUpdate(changes, file), saved, uploaded)).toEqual(outcome)
  })
})

describe('countUpdatedTasks', () => {
  it.each([
    ['assignee alone: the archived task comes off the count', assignee, 2, 1],
    ['assignee alone, server count already low: never below zero', assignee, 0, 0],
    ['assignee with a status: the server count stands', { ...assignee, ...status }, 2, 2],
    ['a file alone: every picked task', {}, null, 2],
  ])('%s', (_name, changes, serverUpdated, updated) => {
    const saved = serverUpdated === null ? null : { refused: false, updated: serverUpdated }

    expect(countUpdatedTasks(planUpdate(changes), saved)).toBe(updated)
  })
})
