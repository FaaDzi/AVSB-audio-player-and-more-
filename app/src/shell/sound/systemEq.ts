// §119: AVSB's EQ in other apps. Android: DynamicsProcessing on their sessions (SystemEq.kt). PC: Equalizer APO,
// kept live through an include file (electron main). Both follow every EQ / Sound change, a moment after it settles.
import { registerPlugin } from '@capacitor/core'
import { useEffect } from 'react'
import { isAndroid } from '../../platform'
import { loudnessMatchDb } from '../../audio/loudness'
import { playingCurveDb } from '../engine'
import { getEq } from '../eqState'
import { onSpatialChange } from '../../spatial/settings'
import type { Biquad } from '../../eq/biquad'
import { otherAppsEq } from './autoEqFollow'
import { getSetting, setSetting, subscribeSettings } from '../settings/store'
import { logLine } from '../logs'
import type { ToastItem } from '../context'

interface SystemEqPlugin {
  set(o: { on: boolean; freqs?: number[]; gains?: number[]; preamp?: number }): Promise<{ on: boolean; sessions?: number }>
  ownPlaying(o: { playing: boolean }): Promise<void>
}
const plugin = isAndroid() ? registerPlugin<SystemEqPlugin>('SystemEq') : null

/** §128: 1/12-octave centres, 20 Hz–19.7 kHz (120 bands): fine enough that the stepped bands follow AVSB's smooth curve. */
export const TWELFTH_OCTAVES = Array.from({ length: 120 }, (_, i) => Math.round(20 * 2 ** (i / 12) * 10) / 10)

/** APO's GraphicEQ line for a curve: "GraphicEQ: 20 1.2; 25 0.8; …". */
export const apoGraphicEq = (freqs: number[], gains: number[], preamp: number) =>
  `Preamp: ${preamp.toFixed(1)} dB\nGraphicEQ: ${freqs.map((f, i) => `${f} ${gains[i].toFixed(1)}`).join('; ')}\n`

interface ApoBridge { apoWrite?: (text: string | null, resting: boolean) => Promise<{ ok: boolean; error?: string }> }

/**
 * The level AVSB's own player gives a curve (galleryPlayer applyGain): loudness-matched to no EQ, plus your preamp,
 * capped so the limiter (−1 dB) shaves at most 1.5 dB. AVSB caps on each song's measured peaks; another app's song
 * can't be measured, so the cap assumes a full-scale peak right at the biggest boost.
 * shortcut: worst-case cap, so a big narrow boost can play a bit quieter here than in AVSB; per-song peaks would need the other app's audio.
 */
export function systemEqLevel(freqs: number[], gains: number[], preampDb: number, limiter = true): number {
  const match = loudnessMatchDb(freqs, gains)
  // Equalizer APO (PC) has no limiter: there the cap keeps peaks at 0 dBFS
  const cap = (limiter ? -1 + 1.5 : 0) - Math.max(0, ...gains)
  return Math.round(Math.min(match + preampDb, cap) * 10) / 10
}

/** What other apps get: the playing curve at TWELFTH_OCTAVES, at the level AVSB's own player would give it. */
export function systemEqCurve(limiter = true, instead: { filters: Biquad[]; preamp: number } | null = null): { gains: number[]; preamp: number } {
  const gains = playingCurveDb(TWELFTH_OCTAVES, instead?.filters).map((g) => Math.round(g * 10) / 10)
  return { gains, preamp: systemEqLevel(TWELFTH_OCTAVES, gains, instead ? instead.preamp : getEq().on ? getEq().preamp : 0, limiter) }
}

/** §136: PC: AVSB is playing, so Equalizer APO (which can't tell apps apart) rests. */
let resting = false
let pushAgain: ((ms: number) => void) | null = null

/** §128: the EQ on the whole output (session 0, Equalizer APO) also reaches AVSB's own sound, which already has it: off while AVSB plays. */
export function useSystemEqOwnPlayback(playing: boolean) {
  useEffect(() => {
    if (plugin) { void plugin.ownPlaying({ playing }).catch(() => {}); return }
    resting = playing
    pushAgain?.(playing ? 0 : 400) // back only once AVSB has really stopped, not between two songs
  }, [playing])
}

export function useSystemEq(toast: (t: ToastItem) => void) {
  useEffect(() => {
    let timer = 0
    let last = ''
    let run = 0
    const push = async () => {
      const mine = ++run
      const instead = getSetting('systemeq') === true ? await otherAppsEq() : null
      if (mine !== run) return // a newer change is on its way
      const on = getSetting('systemeq') === true
      const { gains, preamp } = on ? systemEqCurve(Boolean(plugin), instead) : { gains: [], preamp: 0 }
      const key = JSON.stringify([on, gains, preamp, on && resting])
      // off from the start: nothing to undo, so APO and the Android service are never touched (no admin prompt)
      if (!on && last === '') { last = key; return }
      if (key === last) return
      last = key
      if (plugin) void plugin.set(on ? { on, freqs: TWELFTH_OCTAVES, gains, preamp } : { on: false }).catch((e: unknown) => logLine('WARN', 'EQ', `Other apps: ${String(e)}`))
      else {
        const apo = (window as unknown as { musicHost?: ApoBridge }).musicHost?.apoWrite
        if (apo) void apo(on ? apoGraphicEq(TWELFTH_OCTAVES, gains, preamp) : null, resting).then((r) => { if (!r.ok) { logLine('WARN', 'EQ', `Equalizer APO: ${r.error ?? 'not written'}`); toast(r.error === 'Equalizer APO is not installed' ? 'Install Equalizer APO first (equalizerapo.com), then turn this on again' : `Equalizer APO: ${r.error ?? 'not written'}`); setSetting('systemeq', false) } })
      }
    }
    const soon = (ms: number) => { window.clearTimeout(timer); timer = window.setTimeout(() => void push(), ms) }
    pushAgain = soon
    void push()
    const unsub = subscribeSettings(() => soon(400))
    // §136: Immersion going on or off, or its HRTF, changes what other apps need
    const unsubSpatial = onSpatialChange(() => soon(400))
    return () => { run++; pushAgain = null; unsub(); unsubSpatial(); window.clearTimeout(timer) }
  }, [toast])
}
