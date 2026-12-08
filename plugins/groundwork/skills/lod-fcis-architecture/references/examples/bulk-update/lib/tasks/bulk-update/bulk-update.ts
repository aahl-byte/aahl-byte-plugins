// LOD 2 | Feature | shell: applying a bulk update. Plan it, post it, decide the upload, upload, decide the outcome.

import { decideBulkUpdateOutcome, decideUploadAfterSave, planBulkUpdate } from './bulk-update.core'  // LOD 2 core
import { liveEffects } from './effects'                                                             // LOD 3 shell

export async function applyBulkUpdate(staged, picked, user, effects = liveEffects) {
  const plan = planBulkUpdate(staged, picked, user)
  const saved = plan.request ? await effects.postBulkUpdate(plan.request) : null
  const upload = decideUploadAfterSave(plan, saved)
  const uploaded = upload ? await effects.uploadFile(upload) : null
  return decideBulkUpdateOutcome(plan, saved, uploaded)
}
