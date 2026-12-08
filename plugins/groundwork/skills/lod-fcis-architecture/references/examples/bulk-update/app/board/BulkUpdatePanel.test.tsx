// LOD 1 | Screen | shell test: the panel shows what the feature's outcome says. The features and the notify kit are stubbed.

const mockNotify = { showSuccess: jest.fn(), showStickyWarning: jest.fn() }
jest.mock('@/lib/kit/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/lib/tasks/bulk-update/use-staged-edit', () => ({ useStagedEdit: jest.fn() }))
jest.mock('@/lib/tasks/bulk-update/bulk-update', () => ({ applyBulkUpdate: jest.fn() }))

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useStagedEdit } from '@/lib/tasks/bulk-update/use-staged-edit'
import { applyBulkUpdate } from '@/lib/tasks/bulk-update/bulk-update'
import { draftEdit, markDone, picked } from '@/lib/tasks/bulk-update/bulk-update.fixtures'
import type { ReadyEdit } from '@/lib/tasks/bulk-update/bulk-update.core'
import { BulkUpdatePanel } from './BulkUpdatePanel'

const stubForm = {} as ReturnType<typeof useStagedEdit>['form']

beforeEach(() => jest.resetAllMocks())

function renderPanel(ready: ReadyEdit | null) {
  jest.mocked(useStagedEdit).mockReturnValue({ form: stubForm, file: null, ready, setFile: jest.fn() })
  const handlers = { onClose: jest.fn(), onApplied: jest.fn() }
  render(<BulkUpdatePanel picked={picked} {...handlers} />)
  return handlers
}

function pressApply() {
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
}

it('with nothing to apply, Apply is off', () => {
  renderPanel(null)

  expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled()
})

it('while an update is in flight, Apply is off and the panel cannot close', () => {
  jest.mocked(applyBulkUpdate).mockReturnValue(new Promise(() => {}))
  renderPanel(draftEdit(markDone))

  pressApply()

  expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})

it('a bug in the update: Apply comes back on', async () => {
  jest.mocked(applyBulkUpdate).mockRejectedValue(new TypeError('boom'))
  renderPanel(draftEdit(markDone))

  pressApply()

  await waitFor(() => expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled())
})

it('a failed outcome: shows its message and stays open', async () => {
  jest.mocked(applyBulkUpdate).mockResolvedValue({ kind: 'failed', message: 'Not allowed' })
  const { onClose } = renderPanel(draftEdit(markDone))

  pressApply()

  expect(await screen.findByText('Not allowed')).toBeVisible()
  expect(onClose).not.toHaveBeenCalled()
})

it.each([
  ['without a warning: shows the success alone', null, []],
  ['with a warning: also shows the warning until dismissed', 'File not attached', [['File not attached']]],
])('a landed outcome %s, closes and reports the count', async (_name, warning, warnings) => {
  jest.mocked(applyBulkUpdate).mockResolvedValue({ kind: 'landed', updated: 2, message: 'Updated 2 tasks', warning })
  const { onClose, onApplied } = renderPanel(draftEdit(markDone))

  pressApply()

  await waitFor(() => expect(onApplied).toHaveBeenCalledWith(2))
  expect(mockNotify.showSuccess).toHaveBeenCalledWith('Updated 2 tasks')
  expect(mockNotify.showStickyWarning.mock.calls).toEqual(warnings)
  expect(onClose).toHaveBeenCalled()
})
