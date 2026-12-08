// LOD 2 | Feature: test data for the bulk update, shared by its feature and screen tests.

import { decideReadyEdit, type ReadyEdit } from './bulk-update.core'
import type { SaveResult, UploadResult } from './request'
import type { Task, TaskChanges } from '../types'

export const openTask: Task = { id: 1, title: 'Fix the gate', archived: false }
export const secondOpenTask: Task = { id: 2, title: 'Paint the fence', archived: false }
export const archivedTask: Task = { id: 3, title: 'Close the old account', archived: true }
export const picked: Task[] = [openTask, secondOpenTask]
export const pickedWithArchived: Task[] = [openTask, secondOpenTask, archivedTask]
export const markDone: TaskChanges = { status: 'done' }
export const report = new File(['x'], 'report.pdf')

export const savedTwo: SaveResult = { kind: 'saved', updated: 2 }
export const savedOne: SaveResult = { kind: 'saved', updated: 1 }
export const savedNone: SaveResult = { kind: 'saved', updated: 0 }
export const refused: SaveResult = { kind: 'refused', message: 'Not allowed' }
export const saveUnconfirmed: SaveResult = { kind: 'unconfirmed' }
export const attached: UploadResult = { kind: 'attached' }
export const uploadRefused: UploadResult = { kind: 'refused', message: 'Files over 10 MB are not accepted' }
export const uploadUnconfirmed: UploadResult = { kind: 'unconfirmed' }

/** An edit built through the real rule, so no test hands the feature a state the rule couldn't produce. */
export function draftEdit(changes: TaskChanges, file: File | null = null, tasks: Task[] = picked): ReadyEdit {
  const edit = decideReadyEdit({ changes, file }, tasks)
  if (!edit) throw new Error('This fixture stages nothing to apply.')
  return edit
}

export function draftChangesEdit(file: File | null = null, tasks: Task[] = picked) {
  const edit = draftEdit(markDone, file, tasks)
  if (edit.kind !== 'changes') throw new Error('This fixture stages no changes.')
  return edit
}

export function draftFileOnlyEdit(tasks: Task[] = picked) {
  const edit = draftEdit({}, report, tasks)
  if (edit.kind !== 'file-only') throw new Error('This fixture stages changes.')
  return edit
}
