// LOD 3 | Step | shell: the two effects of a bulk update. Each turns its transport into data and decides nothing.

import { bulkUpdateEndpoint } from './endpoint'                       // LOD 3
import { uploads } from '@/lib/kit/uploads'                           // LOD 4 kit

export const liveEffects: BulkUpdateEffects = {
  async postBulkUpdate(request) {
    const response = await bulkUpdateEndpoint.post(request)
    if (!response.ok) return { refused: true, message: response.error.message }
    return { refused: false, updated: response.data.updated }
  },

  async uploadFile({ file, links, uploader }) {
    try {
      await uploads.send(file, { links, uploader })
      return { attached: true, fileName: file.name }
    } catch {
      return { attached: false, fileName: file.name }
    }
  },
}
