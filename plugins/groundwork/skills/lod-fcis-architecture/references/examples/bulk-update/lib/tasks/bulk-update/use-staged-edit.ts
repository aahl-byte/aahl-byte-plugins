// LOD 2 | Feature | shell: staging a bulk update. Holds the form and the attached file; the rules say what they add up to.

import { useState } from 'react'
import { useForm, type Form } from '@/lib/kit/form'
import { decideReadyEdit, type ReadyEdit } from './bulk-update.core'
import type { Task, TaskChanges } from '../types'

export type StagedEditState = {
  form: Form<TaskChanges>
  file: File | null
  /** The edit Apply would send, or null while there is nothing to apply. */
  ready: ReadyEdit | null
  setFile: (file: File | null) => void
}

export function useStagedEdit(picked: Task[]): StagedEditState {
  const form = useForm<TaskChanges>()
  const [file, setFile] = useState<File | null>(null)

  return { form, file, ready: decideReadyEdit({ changes: form.dirtyValues(), file }, picked), setFile }
}
