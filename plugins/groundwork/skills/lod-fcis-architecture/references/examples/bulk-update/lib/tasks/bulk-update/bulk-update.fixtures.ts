// LOD 2 | Feature: test data for the bulk update, shared by its core and shell tests.

import { planBulkUpdate } from './bulk-update.core'                  // LOD 2 core

export const picked = [{ id: 1, archived: false }, { id: 2, archived: true }]
export const user = { id: 7, email: 'lee@example.com', canAttachFiles: true }
export const status = { status: 'done' }
export const assignee = { assignee: 12 }
export const report = new File(['x'], 'report.pdf')
export const refused = { refused: true, message: 'Not allowed' }
export const savedAll = { refused: false, updated: 2 }
export const attached = { attached: true, fileName: 'report.pdf' }
export const missed = { attached: false, fileName: 'report.pdf' }

export const draftStagedEdit = (changes, file = null) => ({ changes, file })
export const planUpdate = (changes, file = null) => planBulkUpdate(draftStagedEdit(changes, file), picked, user)
