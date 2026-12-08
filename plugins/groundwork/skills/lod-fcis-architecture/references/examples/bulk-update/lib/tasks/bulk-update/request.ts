// LOD 3 | Step: what a bulk update sends, and what each send can come back as.

export type SaveResult = { refused: true; message: string } | { refused: false; updated: number }
export type UploadResult = { attached: boolean; fileName: string }

export function draftUpdateRequest(picked, changes, user): UpdateRequest {
  return { taskIds: picked.map((task) => task.id), changes, actorId: user.id }
}

export function draftFileUpload(file, picked, user): FileUpload {
  return { file, links: picked.map((task) => ({ kind: 'task', id: task.id })), uploader: user.email }
}
