import { describe, expect, it, vi } from 'vitest'
import { audioUrl } from './engine'
import type { Track } from './library'
import { setSetting } from './settings/store'

describe('audioUrl', () => {
  it('asks for low data only for songs streamed from the PC', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    setSetting('lowdata', true)
    try {
      expect(audioUrl({ path: 'D:/Music/a.flac' } as Track)).not.toContain('lowdata')
      expect(audioUrl({ path: 'pc:abc' } as Track)).toContain('&lowdata=1')
    } finally {
      setSetting('lowdata', false)
      vi.unstubAllGlobals()
    }
  })
})

describe('Auto Low Data and the link check (§115 E)', () => {
  it('a passed check turns Auto off; a weak one leaves it on', async () => {
    const { isAdaptiveLowDataActive, linkCheckPasses, noteLinkCheck, setAdaptiveLowData } = await import('./engine')
    expect(linkCheckPasses(8, 149)).toBe(true)
    expect(linkCheckPasses(7.9, 20)).toBe(false)
    expect(linkCheckPasses(50, 200)).toBe(false)
    setAdaptiveLowData(true)
    expect(noteLinkCheck(3, 40)).toBe(false)
    expect(isAdaptiveLowDataActive()).toBe(true)
    expect(noteLinkCheck(25, 40)).toBe(true)
    expect(isAdaptiveLowDataActive()).toBe(false)
  })
})

describe('a PC song while offline', () => {
  it('stops with the reason instead of leaving the last song on, and Play asks for it again', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    vi.stubGlobal('window', globalThis)
    const { inReach, playTrack, setEngineEvents, setPaused } = await import('./engine')
    const onError = vi.fn()
    const onLoading = vi.fn()
    setEngineEvents({ onError, onLoading })
    setSetting('offline_mode', true)
    try {
      const song = { id: 'pc_1', path: 'pc:1', source: 'pc', title: 'Layla', artist: 'Derek' } as Track
      expect(inReach(song)).toBe(false)
      expect(inReach({ ...song, id: 'a1', path: 'content://1', source: undefined } as Track)).toBe(true)
      await playTrack(song)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(onLoading).toHaveBeenLastCalledWith(false)
      setPaused(false)
      expect(onError).toHaveBeenCalledTimes(2)
      // reopening the app offline is no error by itself
      await playTrack(song, false, 50)
      expect(onError).toHaveBeenCalledTimes(2)
    } finally {
      setSetting('offline_mode', false)
      setEngineEvents({})
      vi.unstubAllGlobals()
    }
  })
})
