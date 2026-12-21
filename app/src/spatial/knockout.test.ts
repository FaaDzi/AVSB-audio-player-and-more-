import { describe, expect, it } from 'vitest'
import { answerSound, answerSoundTap, champion, currentPair, EARS_LOSE_PCT, EARS_WIN_PCT, pick, shuffled, soundPair, soundProgress, soundTrial, startKnockout, startSoundTest, tapError, totalPicks } from './knockout'

/** Deterministic "random" that never reorders (j = i every step of Fisher–Yates). */
const keep = () => 0.999999

describe('HRTF knockout', () => {
  it('shuffles without losing or duplicating entries', () => {
    let s = 1
    const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    const out = shuffled(['a', 'b', 'c', 'd', 'e'], rand)
    expect([...out].sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(shuffled(['a', 'b', 'c'], keep)).toEqual(['a', 'b', 'c'])
  })

  it('meets neighbours in order, then the winners, in n − 1 picks', () => {
    let k = startKnockout(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], keep)
    const seen: string[] = []
    // the first-listed entrant always wins
    while (currentPair(k)) {
      const p = currentPair(k)!
      seen.push(p.join(''))
      k = pick(k, p[0])
    }
    expect(seen).toEqual(['ab', 'cd', 'ef', 'gh', 'ac', 'eg', 'ae'])
    expect(champion(k)).toBe('a')
    expect(k.picks).toBe(totalPicks(8))
  })

  it('gives the odd one out a bye', () => {
    let k = startKnockout(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], keep)
    const seen: string[] = []
    while (currentPair(k)) {
      const p = currentPair(k)!
      seen.push(p.join(''))
      k = pick(k, p[1])
    }
    // round 1: ab cd ef gh, i has a bye → b d f h i; round 2: bd fh, i bye → d h i; round 3: dh, i bye → h i
    expect(seen).toEqual(['ab', 'cd', 'ef', 'gh', 'bd', 'fh', 'dh', 'hi'])
    expect(champion(k)).toBe('i')
    expect(k.picks).toBe(8)
  })

  it('ignores a pick that is not in the current pair, and handles tiny brackets', () => {
    const k = startKnockout(['a', 'b', 'c'], keep)
    expect(pick(k, 'c')).toBe(k)
    expect(champion(startKnockout(['solo']))).toBe('solo')
    expect(currentPair(startKnockout([]))).toBeNull()
    expect(champion(startKnockout(['x', 'x']))).toBe('x')
  })
})

describe('§134 Find your sound (base A/B, ears knockout, where-is-it taps)', () => {
  const noShuffle = () => 0.999
  const bases = ['generic', 'ku100']
  const ears = ['e1', 'e2', 'e3']
  /** Answers by a fixed preference order; taps land `off(side)` degrees from the truth. */
  const run = (rank: string[], off: (side: 0 | 1) => number = () => 0) => {
    let t = startSoundTest(bases, ears, noShuffle)
    for (let i = 0; i < 40 && t.blendPct === null; i++) {
      const trial = soundTrial(t)
      if (trial) {
        t = answerSoundTap(t, trial.az + off(trial.side))
        continue
      }
      const p = soundPair(t)!
      t = answerSound(t, rank.indexOf(p[0]) <= rank.indexOf(p[1]) ? p[0] : p[1], ears, noShuffle)
    }
    return t
  }
  const rank = ['ku100', 'generic', 'e2', 'e1', 'e3']

  it('takes 1 + 2 picks and 8 taps, and keeps the chosen base and ears', () => {
    const t = run(rank)
    expect(t).toMatchObject({ base: 'ku100', ears: 'e2' })
    expect(soundProgress(t, bases.length, ears.length)).toEqual({ done: 11, of: 11 })
    expect(t.taps!.trials.filter((x) => x.side === 1)).toHaveLength(4)
  })
  it('starts mostly 3D only when the ears are clearly better at placing the bursts', () => {
    expect(run(rank, (side) => (side === 0 ? 40 : 0)).blendPct).toBe(EARS_WIN_PCT)
    expect(run(rank, (side) => (side === 0 ? 5 : 0)).blendPct).toBe(EARS_LOSE_PCT)
    expect(run(rank).blendPct).toBe(EARS_LOSE_PCT)
  })
  it('"Same" moves the first on, and a single base skips straight to the ears', () => {
    let t = startSoundTest(['generic'], ears, noShuffle)
    expect(t).toMatchObject({ step: 'ears', base: 'generic' })
    const p = soundPair(t)!
    t = answerSound(t, null, ears, noShuffle)
    expect(t.ko.picks).toBe(1)
    expect(soundPair(t)).not.toContain(p[1])
    expect(answerSound(t, 'nope', ears)).toBe(t)
  })
})

describe('§133 tap error', () => {
  it('is the angle off, doubled for a front/back mix-up', () => {
    expect(tapError(0, 20)).toBe(20)
    expect(tapError(30, -30)).toBe(60)
    expect(tapError(0, 180)).toBe(360)
    expect(tapError(30, 150)).toBe(240)
    expect(tapError(-90, -90)).toBe(0)
    expect(tapError(180, -170)).toBe(10)
  })
})
