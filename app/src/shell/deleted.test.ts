// A failed delete keeps the song listed; a deleted one shows again once it's put back; a PC song only leaves the cache
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from './library'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const song = (id: string, path = `C:/m/${id}.flac`) => ({ id, title: id, artist: 'A', album: '', path, folder: 'C:/m/', sec: 200, cover: '', genre: '' }) as unknown as Track
const answer = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => body })))

describe('deleting a song', () => {
  beforeEach(() => { vi.resetModules() })

  it('says so when it failed, and keeps the song', async () => {
    const { overlayTracks, trashTrackOnHost } = await import('./library')
    answer({ ok: false, error: 'locked' })
    expect(await trashTrackOnHost(song('a'))).toMatchObject({ ok: false, error: 'locked' })
    expect(overlayTracks([song('a')], [])).toHaveLength(1)
  })

  it('hides it until the scan has dropped it, then shows it when it is put back', async () => {
    const { forgetDeleted, overlayTracks, trashTrackOnHost } = await import('./library')
    answer({ ok: true })
    expect((await trashTrackOnHost(song('a'))).ok).toBe(true)
    forgetDeleted([song('a')]) // the list from before the delete
    expect(overlayTracks([song('a')], [])).toHaveLength(0)
    forgetDeleted([])
    expect(overlayTracks([song('a')], [])).toHaveLength(1)
  })

  it('keeps a PC song in the library when only the cache was cleared', async () => {
    const { overlayTracks, trashTrackOnHost } = await import('./library')
    answer({ ok: true })
    expect(await trashTrackOnHost(song('pc_a', 'pc:a'))).toMatchObject({ ok: true, where: 'cache' })
    expect(overlayTracks([song('pc_a', 'pc:a')], [])).toHaveLength(1)
  })
})
