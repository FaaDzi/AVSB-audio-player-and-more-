import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blendSets } from './blend'
import { onset } from './headSize'
import { parseHrirFile } from './hrir'
import { magnitude } from './sofa'

const load = (id: string) => parseHrirFile(JSON.parse(readFileSync(new URL(`../../public/data/hrir/${id}.json`, import.meta.url), 'utf-8')))
const base = load('generic')
const ears = load('hutubs-14')
const db = (x: Float32Array, bin: number) => 20 * Math.log10(magnitude(x, 512)[bin] + 1e-12)

describe('§134 Clean ↔ 3D blend', () => {
  it('gives the sets themselves at the ends', () => {
    expect(blendSets(base, ears, 0)).toBe(base)
    expect(blendSets(base, ears, 1)).toBe(ears)
  })
  it('lands between the two in level and in arrival time, with one timing per ear', () => {
    const mid = blendSets(base, ears, 0.5)
    const i = 60 / 5 // 60° left: a clear ITD
    for (const ear of ['left', 'right'] as const) {
      const [b, e, m] = [base.ring[i][ear], ears.ring[i][ear], mid.ring[i][ear]]
      const lo = Math.min(onset(b), onset(e)) - 1.5
      const hi = Math.max(onset(b), onset(e)) + 1.5
      expect(onset(m)).toBeGreaterThan(lo)
      expect(onset(m)).toBeLessThan(hi)
    }
    // level shape: at 8 kHz (bin 85) the left-ear dB sits near the middle of the two, once the overall level is matched
    const rel = (x: Float32Array) => db(x, 85) - db(x, 11) // 8 kHz against 1 kHz
    const [b, e, m] = [base.ring[i].left, ears.ring[i].left, mid.ring[i].left].map(rel)
    expect(Math.abs(m - (b + e) / 2)).toBeLessThan(1.5)
  })
})
