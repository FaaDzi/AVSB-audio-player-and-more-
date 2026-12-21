import { describe, expect, it } from 'vitest'
import { depthDirect, downmix51, splitStereo } from './depth'
import { PAN_SOURCES } from './upmixCore'

const sine = (n: number, hz: number, sr = 48000) => Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * hz * i) / sr) * 0.5)

describe('depth helpers', () => {
  it('downmixes 5.1 with centre and surrounds at -3 dB and no LFE', () => {
    const one = (v: number) => new Float32Array([v])
    const [L, R] = downmix51([one(1), one(0), one(1), one(9), one(1), one(0)])
    expect(L[0]).toBeCloseTo(1 + 2 * Math.SQRT1_2, 5)
    expect(R[0]).toBeCloseTo(Math.SQRT1_2, 5)
  })

  it('splits a centred mono sound into the centre source, lined up with the input, with no ambience', () => {
    const x = sine(48000, 440)
    const outs = splitStereo(x, x)
    const centre = outs[Math.floor(PAN_SOURCES / 2)]
    let err = 0
    let amb = 0
    for (let i = 4096; i < 44000; i++) {
      // a source carries both channels' energy: √2 × each channel
      err = Math.max(err, Math.abs(centre[i] - Math.SQRT2 * x[i]))
      amb = Math.max(amb, Math.abs(outs[PAN_SOURCES][i]), Math.abs(outs[PAN_SOURCES + 1][i]))
    }
    expect(err).toBeLessThan(0.01)
    expect(amb).toBeLessThan(0.01)
  })

  it('leaves the input bit for bit when no ambience is moved', () => {
    const L = sine(1000, 300)
    const R = sine(1000, 500)
    const [oL, oR] = depthDirect(L, R, sine(1000, 50), sine(1000, 70), 0)
    expect(oL).toEqual(L)
    expect(oR).toEqual(R)
  })
})
