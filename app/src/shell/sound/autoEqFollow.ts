// §110: an applied AutoEQ follows a new HRTF, but only while it is still exactly what AutoEQ applied.
import type { Biquad } from '../../eq/biquad'
import { airMode } from '../../audio/filter'
import { loadFit } from '../../fit/fit'
import { kindOfIem } from '../../data/catalog'
import { hrtfInSound, loadSpatial, onSpatialChange, soundHrirId } from '../../spatial/settings'
import type { SpatialSettings } from '../../spatial/types'
import { loadDatabase } from '../database/catalog'
import { autoEq, eqScene, noiseAnc } from '../eqStudio'
import { getEq, presetFrom, setEq, type EqState } from '../eqState'
import { logLine } from '../logs'
import { getSetting, setSetting, subscribeSettings } from '../settings/store'
import { getLab, hrtfTilt, loadDf } from '../settings/EqStudio'
import { loadRefsOnce } from '../tournament/engine'
import { getGear } from './gear'
import { isHeadphoneDevice, isSpeakerDevice, setSessionAutosave } from './gearProfiles'
import { familyOf } from './soundCurve'

const KEY = 'autoeqlast'
const AUTOSAVE = 'Custom EQ 1 (Autosaved)'
/** `hrirId`: the HRTF the target was tilted by, '' when Immersion was on (no tilt; §133). */
export interface AppliedAutoEq { device: string | null; hrirId: string; filters: Biquad[]; preamp: number; /** §133: the noise mode it was made for. */ anc?: string }

/** The HRTF the AutoEQ target follows: none while Immersion has it in the sound already. */
const tiltBy = (s: SpatialSettings) => (hrtfInSound(s) ? '' : soundHrirId(s))

/** Called when AutoEQ is applied: what it set, for which gear and HRTF. */
export function rememberAutoEq(device: string | null, filters: Biquad[], preamp: number) {
  setSetting(KEY, JSON.stringify({ device, hrirId: tiltBy(loadSpatial()), filters, preamp, anc: noiseAnc() } satisfies AppliedAutoEq))
}

function lastAutoEq(): AppliedAutoEq | null {
  try {
    return JSON.parse(String(getSetting(KEY) ?? 'null')) as AppliedAutoEq | null
  } catch {
    return null
  }
}

/** True while the EQ is still what AutoEQ applied for `device` (any edit, preset or other gear makes it yours). */
export function untouched(last: AppliedAutoEq | null, eq: EqState, device: string | null): last is AppliedAutoEq {
  return Boolean(
    last && last.device === device && eq.on && eq.mode === 'advanced+' && eq.preset === AUTOSAVE &&
    eq.preamp === last.preamp && JSON.stringify(eq.filters) === JSON.stringify(last.filters),
  )
}

/** The AutoEQ of the gear's lab settings with the target tilted by `hrirId` ('' = no tilt); null when there is none. */
async function workOut(device: string | null, hrirId: string) {
  const lab = getLab(device)
  const [db, refs, df] = await Promise.all([loadDatabase(), loadRefsOnce(), loadDf()])
  const d = device ? db.catalog.byId.get(device) : undefined
  const strength = isSpeakerDevice(device) ? 0 : isHeadphoneDevice(device) || (d && kindOfIem(d) === 'headphones') ? 0.5 : 1
  const grid = db.catalog.data.grid
  const scene = eqScene({ catalog: db.catalog, refs, fit: loadFit(), airMode: airMode() }, device, { ...lab, hrtf: hrirId ? hrtfTilt(df, hrirId, grid, strength)?.curve ?? null : null })
  const r = autoEq(scene, lab.filters, lab.gentle ? 'standard' : 'precise', familyOf(db.catalog, device) === 'iem')
  return r && { filters: r.filters, preamp: getEq().headroom ? 0 : r.preamp, afterDb: r.afterDb }
}

/**
 * §136: the HRTF the EQ in other apps still needs in its target, or null when they take AVSB's own EQ. Immersion's
 * speakers bring the HRTF only inside AVSB, so an untouched AutoEQ made without the tilt is wrong everywhere else.
 */
export function otherAppsHrir(last: AppliedAutoEq | null, eq: EqState, device: string | null, s: SpatialSettings, labHrtf: boolean): string | null {
  if (!labHrtf || !hrtfInSound(s) || !untouched(last, eq, device)) return null
  const want = soundHrirId(s)
  return last.hrirId === want ? null : want
}

let otherApps: { key: string; eq: Promise<{ filters: Biquad[]; preamp: number } | null> } | null = null
/** §136: the filters other apps get in place of AVSB's while Immersion is on; null = the same as AVSB. Worked out once. */
export function otherAppsEq(): Promise<{ filters: Biquad[]; preamp: number } | null> {
  const device = getGear().active
  const lab = getLab(device)
  const last = lastAutoEq()
  const hrirId = lab.aim.kind === 'off' ? null : otherAppsHrir(last, getEq(), device, loadSpatial(), Boolean(lab.hrtf))
  if (hrirId === null) return Promise.resolve(null)
  const key = JSON.stringify([device, hrirId, lab, last, getEq().headroom, loadFit(), airMode()])
  if (otherApps?.key !== key) {
    otherApps = { key, eq: workOut(device, hrirId).catch((e) => {
      otherApps = null
      logLine('WARN', 'EQ', `EQ for other apps failed: ${e}`)
      return null
    }) }
  }
  return otherApps.eq
}

async function reapply(hrirId: string) {
  const device = getGear().active
  const last = lastAutoEq()
  const lab = getLab(device)
  if (!untouched(last, getEq(), device) || lab.aim.kind === 'off') return
  // nothing to redo: the same HRTF tilt (or none wanted) and the same noise mode
  if ((!lab.hrtf || last.hrirId === hrirId) && (last.anc ?? '') === noiseAnc()) return
  if (!lab.hrtf) hrirId = ''
  const r = await workOut(device, hrirId)
  // the user may have changed something while that loaded
  if (!untouched(lastAutoEq(), getEq(), device) || getGear().active !== device || (lab.hrtf && tiltBy(loadSpatial()) !== hrirId)) return
  if (!r) return
  const eq = getEq()
  const { preamp } = r
  setEq({ mode: 'advanced+', filters: r.filters, preamp, on: true, preset: AUTOSAVE })
  setSessionAutosave(device, presetFrom({ ...eq, filters: r.filters, preamp }, AUTOSAVE, device))
  rememberAutoEq(device, r.filters, preamp)
  logLine('INFO', 'EQ', `AutoEQ redone (${hrirId ? `HRTF ${hrirId}` : 'no HRTF tilt'}${noiseAnc() ? `, ANC ${noiseAnc()}` : ''}): ${r.afterDb.toFixed(1)} dB off target`)
}

/** Started once at launch. */
export function followAutoEq() {
  // the HRTF test picking a new set while Immersion is on changes nothing here; turning Immersion on or off does
  let hrirId = tiltBy(loadSpatial())
  onSpatialChange((s) => {
    if (tiltBy(s) === hrirId) return
    hrirId = tiltBy(s)
    void reapply(hrirId).catch((e) => logLine('WARN', 'EQ', `AutoEQ redo failed: ${e}`))
  })
  // §133: and the noise mode (ANC on/off measurements)
  let anc = noiseAnc()
  subscribeSettings(() => {
    if (noiseAnc() === anc) return
    anc = noiseAnc()
    void reapply(hrirId).catch((e) => logLine('WARN', 'EQ', `AutoEQ redo failed: ${e}`))
  })
}
