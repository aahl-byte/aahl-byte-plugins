// LOD 2 | Feature | core: when a staged edit can be applied. Spec: TASKS.md > Bulk update rules.

export function isReadyToApply(staged): boolean {
  // An attached file is a change in its own right.
  return hasChanges(staged) || staged.file !== null
}

export function hasChanges(staged): boolean {
  return Object.keys(staged.changes).length > 0
}
