// LOD 3 | Step: what a bulk update sends, and what each send can come back as.

import type { BulkUpdateRequest } from '@/app/api/tasks/bulk-update/schema'
import type { Task, TaskChanges } from '../types'

/** The route's own request type, inferred from the schema it validates with. The server takes the actor from the session. */
export type UpdateRequest = BulkUpdateRequest
export type FileUpload = { file: File; links: { kind: 'task'; id: number }[] }

/** A send the server refused says why. A send with no answer, or a server error, can't be confirmed either way. */
export type SaveResult =
  | { kind: 'saved'; updated: number }
  | { kind: 'refused'; message: string }
  | { kind: 'unconfirmed' }
export type UploadResult =
  | { kind: 'attached' }
  | { kind: 'refused'; message: string }
  | { kind: 'unconfirmed' }

export function draftUpdateRequest(tasks: Task[], changes: TaskChanges): UpdateRequest {
  return { taskIds: tasks.map((task) => task.id), changes }
}

export function draftFileUpload(file: File, tasks: Task[]): FileUpload {
  return { file, links: tasks.map((task) => ({ kind: 'task', id: task.id })) }
}
