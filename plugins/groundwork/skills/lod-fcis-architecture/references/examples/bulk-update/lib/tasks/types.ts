// LOD 3 | Step: the task rows a bulk update works with.

export type Task = { id: number; title: string; archived: boolean }
export type TaskChanges = { status?: string; assignee?: number | null; note?: string }
