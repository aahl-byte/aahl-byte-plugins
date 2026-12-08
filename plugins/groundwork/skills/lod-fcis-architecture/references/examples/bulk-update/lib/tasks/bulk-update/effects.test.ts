// LOD 3 | Step | shell test: the live effects turn the route's response and the upload into data. Only the transport is mocked.

jest.mock('./endpoint', () => ({ bulkUpdateEndpoint: { post: jest.fn() } }))
jest.mock('@/lib/kit/uploads', () => ({ uploads: { send: jest.fn() } }))

import { liveEffects } from './effects'
import { bulkUpdateEndpoint } from './endpoint'
import { NetworkError } from '@/lib/kit/endpoint'
import { uploads } from '@/lib/kit/uploads'

const request = { taskIds: [1, 2], changes: { status: 'done' } }
const upload = { file: new File(['x'], 'report.pdf'), links: [{ kind: 'task' as const, id: 1 }] }

describe('postBulkUpdate', () => {
  it.each([
    ['an accepted response: saved, with the count the server updated',
      () => Promise.resolve({ ok: true, data: { updated: 2 } }), { kind: 'saved', updated: 2 }],
    ["a refusal: refused, in the route's words",
      () => Promise.resolve({ ok: false, status: 403, error: { message: 'Not allowed' } }), { kind: 'refused', message: 'Not allowed' }],
    ['a server error: unconfirmed',
      () => Promise.resolve({ ok: false, status: 500, error: { message: 'Internal Server Error' } }), { kind: 'unconfirmed' }],
    ['no response: unconfirmed',
      () => Promise.reject(new NetworkError()), { kind: 'unconfirmed' }],
  ])('%s', async (_name, respond, result) => {
    jest.mocked(bulkUpdateEndpoint.post).mockImplementation(respond)

    await expect(liveEffects.postBulkUpdate(request)).resolves.toEqual(result)
  })

  it('a bug is thrown, not turned into an outcome', async () => {
    jest.mocked(bulkUpdateEndpoint.post).mockRejectedValue(new TypeError('response.data is undefined'))

    await expect(liveEffects.postBulkUpdate(request)).rejects.toThrow(TypeError)
  })
})

describe('uploadFile', () => {
  it.each([
    ['an accepted upload: attached', () => Promise.resolve({ ok: true }), { kind: 'attached' }],
    ["a refusal: refused, in the server's words",
      () => Promise.resolve({ ok: false, status: 413, error: { message: 'Files over 10 MB are not accepted' } }),
      { kind: 'refused', message: 'Files over 10 MB are not accepted' }],
    ['a server error: unconfirmed',
      () => Promise.resolve({ ok: false, status: 502, error: { message: 'Bad Gateway' } }), { kind: 'unconfirmed' }],
    ['no response: unconfirmed', () => Promise.reject(new NetworkError()), { kind: 'unconfirmed' }],
  ])('%s', async (_name, send, result) => {
    jest.mocked(uploads.send).mockImplementation(send)

    await expect(liveEffects.uploadFile(upload)).resolves.toEqual(result)
  })

  it('a bug is thrown, not turned into an outcome', async () => {
    jest.mocked(uploads.send).mockRejectedValue(new TypeError('file.stream is not a function'))

    await expect(liveEffects.uploadFile(upload)).rejects.toThrow(TypeError)
  })
})
