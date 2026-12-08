// LOD 2 | Feature | core test: when a staged edit can be applied.

import { isReadyToApply } from './staged-edit.core'
import { draftStagedEdit, report, status } from './bulk-update.fixtures'

describe('isReadyToApply', () => {
  it.each([
    ['nothing staged: not ready', {}, null, false],
    ['a change staged: ready', status, null, true],
    ['a file alone: ready, since a file is a change', {}, report, true],
  ])('%s', (_name, changes, file, ready) => {
    expect(isReadyToApply(draftStagedEdit(changes, file))).toBe(ready)
  })
})
