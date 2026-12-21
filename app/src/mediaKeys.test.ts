// The PC's media keys reach the player (they were taken over from Windows, and nothing listened)
import { expect, it, vi } from 'vitest'

it('hands a media key to the player', async () => {
  const handlers: Record<string, () => void> = {}
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'app:' } }))
  vi.stubGlobal('navigator', { mediaSession: { setActionHandler: (a: string, h: () => void) => { handlers[a] = h }, metadata: null, playbackState: 'none' } })
  vi.stubGlobal('MediaMetadata', class {})
  const { onMediaControls, setNowPlaying } = await import('./platform')
  const got: string[] = []
  const off = onMediaControls((c) => { got.push(c.action) })
  setNowPlaying({ title: 't', artist: 'a', duration: 1, position: 0, playing: true, coverUrl: null } as Parameters<typeof setNowPlaying>[0])
  handlers.pause(); handlers.nexttrack()
  off(); handlers.play()
  expect(got).toEqual(['pause', 'next'])
})
