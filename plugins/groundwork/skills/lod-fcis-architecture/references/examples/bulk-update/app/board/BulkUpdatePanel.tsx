// LOD 1 | Screen | shell: the Bulk update panel, where a user stages one edit for every picked task and applies it.

import { useState } from 'react'
import { Modal } from '@/lib/kit/modal'
import { useNotify } from '@/lib/kit/notify'
import { FileField } from '@/lib/kit/file-field'
import { assertNever } from '@/lib/kit/assert-never'
import { useStagedEdit } from '@/lib/tasks/bulk-update/use-staged-edit'
import { applyBulkUpdate } from '@/lib/tasks/bulk-update/bulk-update'
import type { ReadyEdit } from '@/lib/tasks/bulk-update/bulk-update.core'
import type { Task } from '@/lib/tasks/types'
import { BulkUpdateForm } from './BulkUpdateForm'
import { ApplyBar } from './ApplyBar'

type BulkUpdatePanelProps = {
  picked: Task[]
  onClose: () => void
  onApplied: (updated: number) => void
}

type PanelState = { kind: 'editing' } | { kind: 'submitting' } | { kind: 'failed'; message: string }

export function BulkUpdatePanel({ picked, onClose, onApplied }: BulkUpdatePanelProps) {
  const { form, file, ready, setFile } = useStagedEdit(picked)
  const notify = useNotify()
  const [panel, setPanel] = useState<PanelState>({ kind: 'editing' })
  const submitting = panel.kind === 'submitting'

  async function submitBulkUpdate(edit: ReadyEdit) {
    setPanel({ kind: 'submitting' })
    let outcome
    try {
      outcome = await applyBulkUpdate(edit)
    } catch (bug) {
      // A bug gives the panel back and still reaches the error reporter.
      setPanel({ kind: 'editing' })
      throw bug
    }

    switch (outcome.kind) {
      case 'landed':
        notify.showSuccess(outcome.message)
        if (outcome.warning) notify.showStickyWarning(outcome.warning)
        onClose()
        onApplied(outcome.updated)
        return
      case 'failed':
        setPanel({ kind: 'failed', message: outcome.message })
        return
      default:
        assertNever(outcome)
    }
  }

  return (
    // The panel can't close mid-update, so a failure always has somewhere to show.
    <Modal title={`Bulk update (${picked.length})`} onClose={submitting ? null : onClose}>
      <BulkUpdateForm form={form} />
      <FileField file={file} onChange={setFile} />
      <ApplyBar
        error={panel.kind === 'failed' ? panel.message : null}
        onApply={ready && !submitting ? () => submitBulkUpdate(ready) : null}
      />
    </Modal>
  )
}
