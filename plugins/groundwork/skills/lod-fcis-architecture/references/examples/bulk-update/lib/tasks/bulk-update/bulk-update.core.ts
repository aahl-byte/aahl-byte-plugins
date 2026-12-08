// LOD 2 | Feature | core: the rules for bulk-updating tasks. Spec: TASKS.md > Bulk update rules.

import { draftFileUpload, type FileUpload, type SaveResult, type UploadResult } from './request'
import {
  composeFileAttachedMessage,
  composeFileOnlyFailure,
  composeFileRefusedWarning,
  composeFileUnconfirmedWarning,
  composeNothingUpdatedFailure,
  composeSaveUnconfirmedFailure,
  composeUpdatedMessage,
} from './messages'
import type { Task, TaskChanges } from '../types'

export type StagedEdit = { changes: TaskChanges; file: File | null }

declare const decided: unique symbol

/** An edit Apply can send. Only decideReadyEdit can build one, so a bulk update never runs with nothing to apply. */
export type ReadyEdit = (ChangesEdit | FileOnlyEdit) & { readonly [decided]: true }
export type ChangesEdit = { kind: 'changes'; changes: TaskChanges; file: File | null; tasks: Task[]; skipped: number }
export type FileOnlyEdit = { kind: 'file-only'; file: File; tasks: Task[]; skipped: number }

export type BulkUpdateOutcome =
  | { kind: 'landed'; updated: number; message: string; warning: string | null }
  | { kind: 'failed'; message: string }

export function decideReadyEdit(staged: StagedEdit, picked: Task[]): ReadyEdit | null {
  const tasks = picked.filter((task) => !task.archived)
  if (tasks.length === 0) return null

  const skipped = picked.length - tasks.length
  if (hasChanges(staged.changes)) return { kind: 'changes', changes: staged.changes, file: staged.file, tasks, skipped } as ReadyEdit
  // An attached file is something to apply on its own.
  if (staged.file) return { kind: 'file-only', file: staged.file, tasks, skipped } as ReadyEdit
  return null
}

export function planUploadAfterSave(edit: ChangesEdit, saved: SaveResult): FileUpload | null {
  if (saved.kind !== 'saved' || !edit.file) return null
  return draftFileUpload(edit.file, edit.tasks)
}

/** `uploaded` is the result of the upload planUploadAfterSave planned, or null when it planned none. */
export function decideChangesOutcome(edit: ChangesEdit, saved: SaveResult, uploaded: UploadResult | null): BulkUpdateOutcome {
  if (saved.kind === 'refused') return { kind: 'failed', message: saved.message }
  if (saved.kind === 'unconfirmed') return { kind: 'failed', message: composeSaveUnconfirmedFailure() }
  if (saved.updated === 0) return { kind: 'failed', message: composeNothingUpdatedFailure() }

  const fileName = edit.file?.name ?? null
  return {
    kind: 'landed',
    updated: saved.updated,
    message: composeUpdatedMessage({
      updated: saved.updated,
      skipped: decideSkippedMention(edit),
      attachedFile: uploaded?.kind === 'attached' ? fileName : null,
    }),
    // The changes were saved by their own call, so a file that didn't attach warns beside the success and undoes nothing.
    warning: fileName && uploaded ? composeFileWarning(fileName, uploaded) : null,
  }
}

export function decideFileOnlyOutcome(edit: FileOnlyEdit, uploaded: UploadResult): BulkUpdateOutcome {
  const taskCount = edit.tasks.length
  if (uploaded.kind === 'refused') return { kind: 'failed', message: uploaded.message }
  if (uploaded.kind === 'unconfirmed') return { kind: 'failed', message: composeFileOnlyFailure(edit.file.name, taskCount) }
  return {
    kind: 'landed',
    updated: taskCount,
    message: composeFileAttachedMessage({ fileName: edit.file.name, taskCount, skipped: decideSkippedMention(edit) }),
    warning: null,
  }
}

function hasChanges(changes: TaskChanges): boolean {
  return Object.values(changes).some((value) => value !== undefined)
}

function decideSkippedMention(edit: ChangesEdit | FileOnlyEdit): number | null {
  return edit.skipped > 0 ? edit.skipped : null
}

function composeFileWarning(fileName: string, uploaded: UploadResult): string | null {
  if (uploaded.kind === 'refused') return composeFileRefusedWarning(fileName, uploaded.message)
  if (uploaded.kind === 'unconfirmed') return composeFileUnconfirmedWarning(fileName)
  return null
}
