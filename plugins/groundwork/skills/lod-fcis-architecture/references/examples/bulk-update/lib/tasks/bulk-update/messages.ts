// LOD 3 | Step: the words a bulk update's outcome shows the user.

export function composeUpdatedMessage(facts: { updated: number; skipped: number | null; attachedFile: string | null }): string {
  const parts = [`Updated ${composeTaskCount(facts.updated)}`]
  if (facts.skipped !== null) parts.push(`skipped ${facts.skipped} archived`)
  if (facts.attachedFile !== null) parts.push(`attached ${facts.attachedFile}`)
  return parts.join(', ')
}

export function composeFileAttachedMessage(facts: { fileName: string; taskCount: number; skipped: number | null }): string {
  const attached = `Attached ${facts.fileName} to ${composeTaskCount(facts.taskCount)}`
  return facts.skipped === null ? attached : `${attached}, skipped ${facts.skipped} archived`
}

export function composeFileRefusedWarning(fileName: string, reason: string): string {
  return `The changes were saved, but ${fileName} wasn't attached: ${reason}`
}

export function composeFileUnconfirmedWarning(fileName: string): string {
  return `The changes were saved, but ${fileName} may not have attached. Check a task before attaching it again.`
}

export function composeFileOnlyFailure(fileName: string, taskCount: number): string {
  return `${fileName} may not have attached to the ${composeTaskCount(taskCount)}. Check a task before attaching it again.`
}

export function composeNothingUpdatedFailure(): string {
  return 'No tasks were updated. Refresh the board to see their current state.'
}

export function composeSaveUnconfirmedFailure(): string {
  return "The update couldn't be confirmed. Refresh the board to see what changed before trying again."
}

function composeTaskCount(count: number): string {
  return `${count} task${count === 1 ? '' : 's'}`
}
