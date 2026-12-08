// LOD 2 | Feature | shell test: the order the effects run in, and that each effect's result reaches the rule that judges it.

import { applyBulkUpdate } from './bulk-update'
import type { BulkUpdateEffects } from './effects'
import type { SaveResult, UploadResult } from './request'
import {
  attached,
  draftEdit,
  markDone,
  refused,
  report,
  saveUnconfirmed,
  savedTwo,
  uploadUnconfirmed,
} from './bulk-update.fixtures'

describe('applyBulkUpdate', () => {
  it.each([
    { name: 'a file alone: uploads only', changes: {}, file: report, saved: savedTwo, uploaded: attached,
      order: ['upload'], outcome: { kind: 'landed', warning: null } },
    { name: 'a file alone that may not have attached: fails', changes: {}, file: report, saved: savedTwo, uploaded: uploadUnconfirmed,
      order: ['upload'], outcome: { kind: 'failed' } },
    { name: 'changes alone: posts only', changes: markDone, file: null, saved: savedTwo, uploaded: attached,
      order: ['post'], outcome: { kind: 'landed', warning: null } },
    { name: 'changes and a file: posts, then uploads', changes: markDone, file: report, saved: savedTwo, uploaded: attached,
      order: ['post', 'upload'], outcome: { kind: 'landed', warning: null } },
    { name: 'changes and a file that may not have attached: lands with a warning', changes: markDone, file: report, saved: savedTwo,
      uploaded: uploadUnconfirmed, order: ['post', 'upload'], outcome: { kind: 'landed', warning: expect.any(String) } },
    { name: 'a refused save: posts, uploads nothing, and fails', changes: markDone, file: report, saved: refused, uploaded: attached,
      order: ['post'], outcome: { kind: 'failed' } },
    { name: 'an unconfirmed save: posts, uploads nothing, and fails', changes: markDone, file: report, saved: saveUnconfirmed,
      uploaded: attached, order: ['post'], outcome: { kind: 'failed' } },
  ])('$name', async ({ changes, file, saved, uploaded, order, outcome }) => {
    const calls: string[] = []
    const effects: BulkUpdateEffects = {
      postBulkUpdate: async (): Promise<SaveResult> => {
        calls.push('post')
        return saved
      },
      uploadFile: async (): Promise<UploadResult> => {
        calls.push('upload')
        return uploaded
      },
    }

    const result = await applyBulkUpdate(draftEdit(changes, file), effects)

    expect(calls).toEqual(order)
    expect(result).toEqual(expect.objectContaining(outcome))
  })
})
