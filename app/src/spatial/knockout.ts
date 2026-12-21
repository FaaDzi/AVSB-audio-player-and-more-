/**
 * A single-elimination bracket over a few candidates (the HRTF picker's "which sounds more outside
 * your head" rounds): neighbours meet in order, winners meet in the next round, an odd one out gets
 * a bye. n candidates take n − 1 picks.
 */
export interface Knockout {
  /** This round's entrants, in meeting order. */
  pool: string[]
  /** Winners so far this round. */
  winners: string[]
  /** Index in `pool` of the next pair's first entrant. */
  at: number
  /** Picks made so far. */
  picks: number
}

/** Fisher–Yates shuffle with an injectable random source. */
export function shuffled<T>(xs: readonly T[], rand: () => number = Math.random): T[] {
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Moves past byes and finished rounds until a pair is due or one entrant is left. */
function settle(k: Knockout): Knockout {
  let { pool, winners, at } = k
  for (;;) {
    if (pool.length <= 1) return { ...k, pool, winners: [], at: 0 }
    if (at === pool.length - 1) {
      winners = [...winners, pool[at]]
      at = pool.length
    }
    if (at >= pool.length) {
      pool = winners
      winners = []
      at = 0
      continue
    }
    return { ...k, pool, winners, at }
  }
}

/** A bracket over `ids` in a random order (duplicates dropped). */
export function startKnockout(ids: readonly string[], rand: () => number = Math.random): Knockout {
  return settle({ pool: shuffled([...new Set(ids)], rand), winners: [], at: 0, picks: 0 })
}

/** The pair to compare now, or null when the bracket is decided. */
export function currentPair(k: Knockout): [string, string] | null {
  return k.pool.length > 1 ? [k.pool[k.at], k.pool[k.at + 1]] : null
}

export function champion(k: Knockout): string | null {
  return k.pool.length === 1 ? k.pool[0] : null
}

/** Total picks a bracket over n entrants takes. */
export function totalPicks(n: number): number {
  return Math.max(0, n - 1)
}

/** Record the winner of the current pair. */
export function pick(k: Knockout, winner: string): Knockout {
  const pair = currentPair(k)
  if (!pair || !pair.includes(winner)) return k
  return settle({ ...k, winners: [...k.winners, winner], at: k.at + 2, picks: k.picks + 1 })
}

/**
 * §134 "Find your sound": the test tunes rather than picks. Step 1 (base): one A/B between the clean dummy heads.
 * Step 2 (ears): a knockout over the real-ear group heads, each heard alone. Step 3 (taps), "where is it": short
 * bursts from TAP_SPOTS through the clean base alone and through the chosen ears alone, shuffled and blind; you tap
 * where you heard each. Ears clearly better (CLOSE_DEG less error in total) start "Clean ↔ 3D" at EARS_WIN_PCT,
 * otherwise at EARS_LOSE_PCT. "Same" moves the first of the pair on.
 */
export interface SoundTest {
  step: 'base' | 'ears' | 'taps'
  ko: Knockout
  base: string | null
  ears: string | null
  /** Picks made in the finished A/B steps. */
  before: number
  /** Step 3: the bursts in the order they play (side 0 = the base, 1 = the ears), and each tap's error (degrees). */
  taps: { trials: { side: 0 | 1; az: number }[]; errs: number[] } | null
  /** Where "Clean ↔ 3D" starts, once the taps are done. */
  blendPct: number | null
}

/** §133: where the bursts come from (degrees, + = left): front, front-left, right, behind. */
export const TAP_SPOTS: readonly number[] = [0, 30, -90, 180]
/** The ears have to be this much better in total (degrees) to start mostly 3D. */
const CLOSE_DEG = 30
export const EARS_WIN_PCT = 60
export const EARS_LOSE_PCT = 20

export function startSoundTest(bases: readonly string[], ears: readonly string[], rand: () => number = Math.random): SoundTest {
  return nextStep({ step: 'base', ko: startKnockout(bases, rand), base: null, ears: null, before: 0, taps: null, blendPct: null }, ears, rand)
}

/** Moves on while a step has only one entrant. */
function nextStep(t: SoundTest, ears: readonly string[], rand: () => number): SoundTest {
  const won = champion(t.ko)
  if (!won) return t
  const before = t.before + t.ko.picks
  if (t.step === 'base') return nextStep({ ...t, step: 'ears', base: won, before, ko: startKnockout(ears, rand) }, ears, rand)
  const trials = shuffled(([0, 1] as const).flatMap((side) => TAP_SPOTS.map((az) => ({ side, az }))), rand)
  return { ...t, step: 'taps', ears: won, before, taps: { trials, errs: [] } }
}

/** The two sets of the A/B in play (unordered: the UI shuffles A and B), or null in the taps / once done. */
export function soundPair(t: SoundTest): [string, string] | null {
  return t.taps ? null : currentPair(t.ko)
}

/** The burst due now: which side (0 base, 1 ears) and where, or null. */
export function soundTrial(t: SoundTest): { side: 0 | 1; az: number } | null {
  return t.taps && t.blendPct === null ? t.taps.trials[t.taps.errs.length] ?? null : null
}

/** Steps done so far (picks and taps), and how many the whole test takes. */
export function soundProgress(t: SoundTest, bases: number, ears: number): { done: number; of: number } {
  const done = t.before + (t.taps ? t.taps.errs.length : t.ko.picks)
  return { done, of: Math.max(totalPicks(bases) + totalPicks(ears) + 2 * TAP_SPOTS.length, done + (t.blendPct === null ? 1 : 0)) }
}

/** Records an A/B answer: the chosen set's id, or null for "Same". */
export function answerSound(t: SoundTest, chosen: string | null, ears: readonly string[], rand: () => number = Math.random): SoundTest {
  const pair = soundPair(t)
  if (!pair || (chosen !== null && !pair.includes(chosen))) return t
  return nextStep({ ...t, ko: pick(t.ko, chosen ?? pair[0]) }, ears, rand)
}

/** Degrees between two azimuths (0–180). */
const apart = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180)

/** A tap's error: how far off it is, doubled for a front/back mix-up (the tap is nearer the mirror place). */
export function tapError(az: number, tapped: number): number {
  const e = apart(az, tapped)
  return e > 45 && apart(180 - az, tapped) < e ? 2 * e : e
}

/** Records a tap (azimuth, + = left). */
export function answerSoundTap(t: SoundTest, tapped: number): SoundTest {
  const trial = soundTrial(t)
  if (!trial || !t.taps) return t
  const taps = { ...t.taps, errs: [...t.taps.errs, tapError(trial.az, tapped)] }
  if (taps.errs.length < taps.trials.length) return { ...t, taps }
  const total = (side: 0 | 1) => taps.trials.reduce((sum, tr, i) => sum + (tr.side === side ? taps.errs[i] : 0), 0)
  return { ...t, taps, blendPct: total(1) + CLOSE_DEG < total(0) ? EARS_WIN_PCT : EARS_LOSE_PCT }
}
