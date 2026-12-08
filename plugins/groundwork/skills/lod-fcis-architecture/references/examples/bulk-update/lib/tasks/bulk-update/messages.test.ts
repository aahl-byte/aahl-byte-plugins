// LOD 3 | Step test: the messages count tasks in words that read right for one task or several.

import { composeFileAttachedMessage, composeUpdatedMessage } from './messages'

describe('composeUpdatedMessage', () => {
  it.each([
    ['one task', { updated: 1, skipped: null, attachedFile: null }, 'Updated 1 task'],
    ['several tasks', { updated: 2, skipped: null, attachedFile: null }, 'Updated 2 tasks'],
    ['skipped tasks and a file', { updated: 2, skipped: 1, attachedFile: 'report.pdf' },
      'Updated 2 tasks, skipped 1 archived, attached report.pdf'],
  ])('%s', (_name, facts, message) => {
    expect(composeUpdatedMessage(facts)).toBe(message)
  })
})

describe('composeFileAttachedMessage', () => {
  it.each([
    ['one task', { fileName: 'report.pdf', taskCount: 1, skipped: null }, 'Attached report.pdf to 1 task'],
    ['skipped tasks', { fileName: 'report.pdf', taskCount: 2, skipped: 1 }, 'Attached report.pdf to 2 tasks, skipped 1 archived'],
  ])('%s', (_name, facts, message) => {
    expect(composeFileAttachedMessage(facts)).toBe(message)
  })
})
