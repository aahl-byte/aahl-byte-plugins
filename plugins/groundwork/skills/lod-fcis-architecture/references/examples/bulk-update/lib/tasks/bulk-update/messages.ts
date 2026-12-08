// LOD 3 | Step: the words a bulk update's outcome shows the user.

export function composeSuccessMessage(updated, uploaded): string {
  const tasks = `Updated ${updated} task${updated === 1 ? '' : 's'}`
  return uploaded?.attached ? `${tasks}, attached ${uploaded.fileName}` : tasks
}

export function composeFileNotAttachedWarning(fileName, updated): string {
  return `The changes were applied, but ${fileName} could not be attached to the ${updated} updated tasks.`
}

export function composeFileOnlyFailure(fileName, taskCount): string {
  return `${fileName} could not be attached to the ${taskCount} tasks. Nothing else was submitted, so nothing changed.`
}
