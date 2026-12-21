import { describe, expect, it } from 'vitest'
import { TWELFTH_OCTAVES, systemEqLevel } from './systemEq'

const f = TWELFTH_OCTAVES
const flat = f.map(() => 0)

describe('EQ in other apps: level (§128)', () => {
  it('a flat curve with no preamp leaves the level alone', () => {
    expect(systemEqLevel(f, flat, 0)).toBe(0)
  })
  it('your preamp is counted once, not on top of a cut for the boosts', () => {
    // the owner's CHU II curve: +1.4…+3.4 dB, preamp −3.5. The old rule sent −6.9.
    const chu = f.map((x) => (x < 3000 ? 2.5 : 0))
    const p = systemEqLevel(f, chu, -3.5)
    expect(p).toBeGreaterThan(-6.9)
    expect(p).toBeLessThanOrEqual(-3.5)
  })
  it('a broad boost is loudness-matched like AVSB: a +3 dB tilt everywhere plays as flat', () => {
    expect(systemEqLevel(f, f.map(() => 3), 0)).toBeCloseTo(-3, 1)
  })
  it('a big narrow boost is capped so the limiter shaves at most 1.5 dB (none on PC)', () => {
    const peak = f.map((x) => (x > 60 && x < 70 ? 10 : 0))
    expect(systemEqLevel(f, peak, 0)).toBe(-9.5)
    expect(systemEqLevel(f, peak, 0, false)).toBe(-10)
  })
})
