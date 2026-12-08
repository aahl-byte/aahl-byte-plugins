// LOD 2 | Feature | core: the rules for bulk-updating tasks. Spec: TASKS.md > Bulk update rules.

import { hasChanges } from './staged-edit.core'                                       // LOD 2 core
import { draftFileUpload, draftUpdateRequest } from './request'                        // LOD 3
import { composeFileNotAttachedWarning, composeFileOnlyFailure, composeSuccessMessage } from './messages'  // LOD 3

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

function countArchivedTasks(picked): number {
  return picked.filter((task) => task.archived).length
}

function isAssigneeTheOnlyChange(changes): boolean {
  return changes.assignee !== undefined && Object.keys(changes).length === 1
}
