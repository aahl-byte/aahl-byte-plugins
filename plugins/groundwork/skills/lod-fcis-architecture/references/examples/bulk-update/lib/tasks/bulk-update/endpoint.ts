// LOD 3 | Step | shell: the bulk update route, typed by the schemas the route itself validates with.

import { defineEndpoint } from '@/lib/kit/endpoint'
import { BulkUpdateRequestSchema, BulkUpdateResultSchema } from '@/app/api/tasks/bulk-update/schema'

export const bulkUpdateEndpoint = defineEndpoint({
  path: '/api/tasks/bulk-update',
  input: BulkUpdateRequestSchema,
  output: BulkUpdateResultSchema,
})
