// LOD 3 | Step: the bulk update route, typed by the schemas the route itself validates with.

import { defineEndpoint } from '@/lib/kit/endpoint'                          // LOD 4 kit
import { BulkUpdateRequestSchema, BulkUpdateResultSchema } from '@/app/api/tasks/bulk-update/schema'  // LOD 3

export const bulkUpdateEndpoint = defineEndpoint({
  path: '/api/tasks/bulk-update',
  input: BulkUpdateRequestSchema,
  output: BulkUpdateResultSchema,
})
