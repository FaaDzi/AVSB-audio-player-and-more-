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

  it('a deleted copy can be downloaded again', async () => {
    const { downloadedAs, forgetDownload, rememberDownload } = await import('./downloadPairs')
    rememberDownload('pc_1', 'a9')
    expect(forgetDownload('a9')).toBe('pc_1')
    expect(downloadedAs('pc_1')).toBeUndefined()
    expect(forgetDownload('a9')).toBeUndefined()
  })

  it('Small converts a FLAC, but keeps a song that is about that small already', async () => {
    const { bytesAs } = await import('./downloads')
    expect(bytesAs({ size: 28_000_000, sec: 264 }, 'small')).toBe(264 * 16_500)
    expect(bytesAs({ size: 28_000_000, sec: 264 }, 'original')).toBe(28_000_000)
    expect(bytesAs({ size: 4_500_000, sec: 264 }, 'small')).toBe(4_500_000)
    expect(bytesAs({ size: 28_000_000, sec: 0 }, 'small')).toBe(28_000_000) // length unknown: no guess
  }, 30_000)

  it('the storage slider follows the device: free + used - 1.5 GB', async () => {
    const { cacheRange } = await import('./downloads')
    const GB = 1024 ** 3
    expect(cacheRange(51 * GB, 0)).toEqual({ max: 49, step: 1 })
    expect(cacheRange(41 * GB, 10 * GB)).toEqual({ max: 49, step: 1 }) // its own songs don't shrink it
    expect(cacheRange(4.2 * GB, 0.1 * GB)).toEqual({ max: 2.5, step: 0.5 })
    expect(cacheRange(1 * GB, 0)).toEqual({ max: 0, step: 0.5 })
  }, 30_000)

  it('an old analysis loses its spectrogram, nothing else', async () => {
    const { slimOldAnalyses } = await import('./downloads')
    const small = JSON.stringify({ lufs: -9, spectrogramCols: [] })
    store.set('analysis_a1', JSON.stringify({ lufs: -8, spectrogramCols: Array(9000).fill(-20) }))
    store.set('analysis_a2', small)
    store.set('shell.settings.v1', 'x'.repeat(30_000))
    vi.stubGlobal('localStorage', new Proxy(localStorage, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }))
    slimOldAnalyses()
    expect(JSON.parse(store.get('analysis_a1')!)).toEqual({ lufs: -8, spectrogramCols: [] })
    expect(store.get('analysis_a2')).toBe(small)
    expect(store.get('shell.settings.v1')).toHaveLength(30_000)
  }, 30_000)

  it('the finished note names the songs', async () => {
    const { doneNote } = await import('./downloads')
    expect(doneNote(['goosebumps - Travis Scott'], [])).toEqual({ heading: 'Downloaded 1 song', text: 'goosebumps - Travis Scott' })
    expect(doneNote(['a', 'b'], [{ title: 'c', why: 'cut off' }])).toEqual({ heading: 'Downloaded 2 songs, 1 song failed', text: 'Failed: c (cut off)\na\nb' })
    expect(doneNote([], [{ title: 'c', why: 'cut off' }]).heading).toBe('Download: 1 song failed')
    expect(doneNote([], []).text).toBe('') // nothing happened: no note
  }, 30_000)
})
