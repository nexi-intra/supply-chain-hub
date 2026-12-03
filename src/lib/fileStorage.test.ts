import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileStorage } from './fileStorage'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('fileStorage ids', () => {
  it('stores images and Word files under ids from the system generator, in their usual form', async () => {
    const bytes = Array.from({ length: 18 }, (_, index) => index)
    vi.stubGlobal('crypto', { getRandomValues: (target: Uint8Array) => { for (let i = 0; i < target.length; i++) target[i] = bytes.shift() ?? 0; return target } })
    const set = vi.fn(async (_key: string, _value: unknown) => {})
    vi.stubGlobal('window', { kv: { set, delete: vi.fn() } })
    vi.spyOn(Date, 'now').mockReturnValue(36)
    const insecure = vi.spyOn(Math, 'random')

    const image = await fileStorage.uploadImage(new File([new Uint8Array([1, 2, 3])], 'kort.png', { type: 'image/png' }))
    const word = await fileStorage.uploadFile(new File([new Uint8Array([1, 2, 3])], 'guide.docx'))

    expect(image.fileId).toBe('file_36_012345678')
    expect(word.url).toBe('kv://file_36_9abcdefgh')
    expect(set.mock.calls.map(([key]) => key)).toEqual(['file_36_012345678_meta', 'file_36_9abcdefgh_meta'])
    expect(insecure).not.toHaveBeenCalled()
  })
})

describe('fileStorage.deleteFile', () => {
  it('deletes the metadata and every chunk of an old chunked file at the same time', async () => {
    const pending: Array<() => void> = []
    const remove = vi.fn((_key: string) => new Promise<void>((resolve) => { pending.push(resolve) }))
    vi.stubGlobal('window', { kv: { get: vi.fn().mockResolvedValue({ chunkCount: 3 }), delete: remove } })
    const deletion = fileStorage.deleteFile('kv://file_1')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(remove.mock.calls.map(([key]) => key)).toEqual(['file_1_meta', 'file_1_chunk_0', 'file_1_chunk_1', 'file_1_chunk_2'])
    pending.forEach((finish) => finish())
    await deletion
  })

  it('deletes a legacy single-key file', async () => {
    const remove = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { kv: { get: vi.fn().mockResolvedValue(undefined), delete: remove } })
    await fileStorage.deleteFile('kv://legacy')
    expect(remove).toHaveBeenCalledWith('legacy')
  })
})
