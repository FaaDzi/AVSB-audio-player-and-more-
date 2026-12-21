// §139 A1: a song that can't be read gives an error, never made-up numbers
import { expect, it, vi } from 'vitest'
import type { Track } from '../library'
import { decodeAndAnalyzeTrack } from './SongPage'

it('fails instead of inventing an analysis', async () => {
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }))
  await expect(decodeAndAnalyzeTrack({ id: 'x', path: 'D:/x.flac', format: 'FLAC' } as Track)).rejects.toThrow('HTTP 404')
})
