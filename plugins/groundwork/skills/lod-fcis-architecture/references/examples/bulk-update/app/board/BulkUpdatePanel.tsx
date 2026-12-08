// LOD 1 | Screen | shell: the Bulk update panel, where a user stages one edit for every picked task and applies it.

import { useState } from 'react'                                         // LOD 4 kit
import { Modal } from '@/lib/kit/modal'                                  // LOD 4 kit
import { useNotify } from '@/lib/kit/notify'                             // LOD 4 kit
import { FileField } from '@/lib/kit/file-field'                         // LOD 4 kit
import { useStagedEdit } from '@/lib/tasks/bulk-update/use-staged-edit'  // LOD 2 shell
import { applyBulkUpdate } from '@/lib/tasks/bulk-update/bulk-update'    // LOD 2 shell
import { BulkUpdateForm } from './BulkUpdateForm'                        // LOD 1 screen part
import { ApplyBar } from './ApplyBar'                                    // LOD 1 screen part

export function BulkUpdatePanel({ picked, user, onClose, onApplied }) {
  const edit = useStagedEdit(picked)
  const notify = useNotify()
  const [error, setError] = useState(null)

  async function submitBulkUpdate() {
    const outcome = await applyBulkUpdate(edit.staged, picked, user)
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
      <ApplyBar error={error} canApply={edit.ready} onApply={submitBulkUpdate} />
    </Modal>
  )
}
