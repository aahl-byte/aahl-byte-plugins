// LOD 2 | Feature | shell test: the order the effects run in, with a fake effects object passed in.

import { applyBulkUpdate } from './bulk-update'
import { attached, draftStagedEdit, picked, refused, report, status, user } from './bulk-update.fixtures'

it('a refused save sends no upload', async () => {
  const calls = []
  const effects = {
    postBulkUpdate: async () => (calls.push('post'), refused),
    uploadFile: async () => (calls.push('upload'), attached),
  }

  await applyBulkUpdate(draftStagedEdit(status, report), picked, user, effects)

  expect(calls).toEqual(['post'])
})
