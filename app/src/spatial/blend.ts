import { onset, shift } from './headSize'
import { levelRing, magnitude, minPhase } from './sofa'
import type { HrirSet } from './types'

/** §134: the clean dummy heads the "Clean ↔ 3D" slider starts from; every other set is "ears" blended in. */
export const BASE_IDS = ['generic', 'sadie-ku100'] as const
export type BaseId = (typeof BASE_IDS)[number]
export const isBaseId = (id: string): id is BaseId => (BASE_IDS as readonly string[]).includes(id)
/** The real ears "Out in front" blends in until the test or "Try other ears" picks others (the owner's §133 pick). */
export const DEFAULT_EARS = 'hutubs-14'

const NFFT = 512

/**
 * §134 "Clean ↔ 3D": `t` of the way from the clean `base` to the real `ears`, per direction and ear. Only the level
 * spectrum is mixed (in dB, so the ears' notches fade in rather than comb-filter), rebuilt as minimum phase, and
 * placed at an arrival time mixed the same way, so there is one ear-to-ear timing, never two summed (council §134).
 * t = 0 and 1 give the sets as they are. Both sets at the same rate, step and length (the bundled ones are).
 */
export function blendSets(base: HrirSet, ears: HrirSet, t: number): HrirSet {
  if (t <= 0.005 || base.id === ears.id) return base
  if (t >= 0.995) return ears
  const taps = base.ring[0].left.length
  const one = (b: Float32Array, e: Float32Array) => {
    const mb = magnitude(b, NFFT)
    const me = magnitude(e, NFFT)
    const mix = mb.map((v, i) => Math.exp((1 - t) * Math.log(Math.max(v, 1e-8)) + t * Math.log(Math.max(me[i], 1e-8))))
    const mp = Float32Array.from(minPhase(mix).subarray(0, taps))
    return shift(mp, (1 - t) * onset(b) + t * onset(e) - onset(mp))
  }
  const ring = base.ring.map((p, i) => ({ left: one(p.left, ears.ring[i].left), right: one(p.right, ears.ring[i].right) }))
  return { ...base, id: `${base.id}+${ears.id}@${Math.round(t * 100)}`, name: `${base.name} + ${ears.name}`, ring: levelRing(ring, base.stepDeg) }
}
