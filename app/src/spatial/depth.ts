// §128 R1.3: helpers for the immersion listening test (Off / real 5.1 / 360 / Depth) and, once picked, the Depth mode.
import { FRAME, PanSplitter, UPMIX_OUTPUTS } from './upmixCore'

/** Where real 5.1 speakers sit (ITU-R BS.775), + = left, in Web Audio's 6-channel order L R C LFE SL SR. LFE: none. */
export const SURROUND_AZ = [30, -30, 0, null, 110, -110] as const

const HALF = Math.SQRT1_2

/** 5.1 (L R C LFE SL SR) to stereo, ITU style: centre and surrounds at −3 dB, LFE left out (as ffmpeg does). */
export function downmix51(ch: Float32Array[]): [Float32Array, Float32Array] {
  const [l, r, c, , sl, sr] = ch
  const L = new Float32Array(l.length)
  const R = new Float32Array(l.length)
  for (let i = 0; i < l.length; i++) {
    L[i] = l[i] + HALF * c[i] + HALF * sl[i]
    R[i] = r[i] + HALF * c[i] + HALF * sr[i]
  }
  return [L, R]
}

/** The 360 split of a whole stereo clip: UPMIX_OUTPUTS mono streams, lined up with the input (FRAME latency removed). */
export function splitStereo(L: Float32Array, R: Float32Array): Float32Array[] {
  const sp = new PanSplitter()
  const n = L.length
  const outs = Array.from({ length: UPMIX_OUTPUTS }, () => new Float32Array(n + FRAME))
  const block = 128
  const pad = new Float32Array(FRAME)
  const inL = new Float32Array(n + FRAME)
  const inR = new Float32Array(n + FRAME)
  inL.set(L)
  inR.set(R)
  inL.set(pad, n)
  for (let i = 0; i < n + FRAME; i += block) {
    const e = Math.min(n + FRAME, i + block)
    sp.process(inL.subarray(i, e), inR.subarray(i, e), outs.map((o) => o.subarray(i, e)))
  }
  return outs.map((o) => o.slice(FRAME))
}

/**
 * Depth's untouched part: the input with `amount` of its ambience taken out (it comes back placed through the HRTF).
 * amount 0 = the input, bit for bit.
 */
export function depthDirect(L: Float32Array, R: Float32Array, ambL: Float32Array, ambR: Float32Array, amount: number): [Float32Array, Float32Array] {
  if (amount === 0) return [L.slice(), R.slice()]
  const oL = new Float32Array(L.length)
  const oR = new Float32Array(R.length)
  for (let i = 0; i < L.length; i++) {
    oL[i] = L[i] - amount * ambL[i]
    oR[i] = R[i] - amount * ambR[i]
  }
  return [oL, oR]
}

/** RMS over all channels, for level-matching the versions. */
export function rms(ch: Float32Array[]): number {
  let s = 0
  let n = 0
  for (const c of ch) {
    for (let i = 0; i < c.length; i++) s += c[i] * c[i]
    n += c.length
  }
  return n ? Math.sqrt(s / n) : 0
}
