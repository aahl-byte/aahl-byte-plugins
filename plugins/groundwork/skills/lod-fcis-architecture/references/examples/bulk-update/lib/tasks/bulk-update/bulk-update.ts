// LOD 2 | Feature | shell: applying a bulk update.

import { decideChangesOutcome, decideFileOnlyOutcome, planUploadAfterSave } from './bulk-update.core'
import type { BulkUpdateOutcome, ReadyEdit } from './bulk-update.core'
import { draftFileUpload, draftUpdateRequest } from './request'
import { liveEffects, type BulkUpdateEffects } from './effects'

export async function applyBulkUpdate(edit: ReadyEdit, effects: BulkUpdateEffects = liveEffects): Promise<BulkUpdateOutcome> {
  if (edit.kind === 'file-only') {
    const uploaded = await effects.uploadFile(draftFileUpload(edit.file, edit.tasks))
    return decideFileOnlyOutcome(edit, uploaded)
  }

  const saved = await effects.postBulkUpdate(draftUpdateRequest(edit.tasks, edit.changes))
  const upload = planUploadAfterSave(edit, saved)
  const uploaded = upload ? await effects.uploadFile(upload) : null
  return decideChangesOutcome(edit, saved, uploaded)
}
