// LOD 2 | Feature | shell: staging a bulk update. Holds the form and the attached file; the rules say when it can be applied.

import { useState } from 'react'                                     // LOD 4 kit
import { useForm } from '@/lib/kit/form'                             // LOD 4 kit
import { isReadyToApply } from './staged-edit.core'                  // LOD 2 core

export function useStagedEdit(picked) {
  const form = useForm()
  const [file, setFile] = useState(null)
  const staged = { changes: form.dirtyValues(), file }

  return { form, staged, ready: isReadyToApply(staged), attach: setFile }
}
