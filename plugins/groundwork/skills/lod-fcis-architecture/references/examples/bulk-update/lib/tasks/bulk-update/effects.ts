// LOD 3 | Step | shell: the two effects of a bulk update. Each turns its transport into data and decides nothing.
// The kit gives every error response a message, so a refusal always has words to show.

import { bulkUpdateEndpoint } from './endpoint'
import { NetworkError } from '@/lib/kit/endpoint'
import { uploads } from '@/lib/kit/uploads'
import type { FileUpload, SaveResult, UpdateRequest, UploadResult } from './request'

export type BulkUpdateEffects = {
  postBulkUpdate: (request: UpdateRequest) => Promise<SaveResult>
  uploadFile: (upload: FileUpload) => Promise<UploadResult>
}

export const liveEffects: BulkUpdateEffects = {
  async postBulkUpdate(request) {
    try {
      const response = await bulkUpdateEndpoint.post(request)
      if (response.ok) return { kind: 'saved', updated: response.data.updated }
      if (response.status < 500) return { kind: 'refused', message: response.error.message }
      return { kind: 'unconfirmed' }
    } catch (error) {
      // No answer means the save may or may not have landed. Anything else is a bug, not an outcome.
      if (error instanceof NetworkError) return { kind: 'unconfirmed' }
      throw error
    }
  },

  async uploadFile(upload) {
    try {
      const response = await uploads.send(upload.file, { links: upload.links })
      if (response.ok) return { kind: 'attached' }
      if (response.status < 500) return { kind: 'refused', message: response.error.message }
      return { kind: 'unconfirmed' }
    } catch (error) {
      if (error instanceof NetworkError) return { kind: 'unconfirmed' }
      throw error
    }
  },
}
