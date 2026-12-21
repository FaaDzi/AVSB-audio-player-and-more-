// §139 A8/A9: a downloaded PC song and its copy on the phone are one song, with one heart
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryData, Track } from './library'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const song = (id: string, title: string, path = `pc:${id}`) => ({ id, title, artist: 'A', path, sec: 200, cover: '', genre: '' }) as unknown as Track

describe('downloads', () => {
  beforeEach(() => { store.clear(); vi.resetModules() })

  it('lists the copy once, even when its file has no tags to match by', async () => {
    const { rememberDownload } = await import('./downloadPairs')
    const { mergeTwins } = await import('./library')
    const pc = song('pc_1', 'Real Name')
    const copy = song('a9', 'track01', 'content://9')
    expect(mergeTwins([pc, copy])).toHaveLength(2)
    rememberDownload('pc_1', 'a9')
    expect(mergeTwins([pc, copy]).map((t) => [t.id, t.pcTwin])).toEqual([['a9', 'pc_1']])
  })

  it('takes the heart off both, from either one', async () => {
    const { rememberDownload } = await import('./downloadPairs')
    const { isLiked, likeToo, toggleLike } = await import('./favorites')
    let data: LibraryData = { tracks: [], playlists: [] }
    const put = (d: LibraryData) => { data = d }
    toggleLike(song('pc_1', 'x'), data, put)
    rememberDownload('pc_1', 'a9')
    likeToo('a9')
    expect(data.playlists[0].tracks).toEqual(['pc_1'])
    expect(toggleLike(song('a9', 'x', 'content://9'), data, put)).toBe(false)
    expect([isLiked('pc_1'), isLiked('a9')]).toEqual([false, false])
    expect(data.playlists[0].tracks).toEqual([])
  })

  it('a liked song waits for Wi-Fi; one you asked for starts at once', async () => {
    const { canStart } = await import('./downloads')
    expect(canStart({ auto: true }, { offline: false, mobile: true })).toBe(false)
    expect(canStart({ auto: true }, { offline: false, mobile: false })).toBe(true)
    expect(canStart({ auto: false }, { offline: false, mobile: true })).toBe(true)
  }, 30_000) // loads the whole player, slow while other jobs run
})
