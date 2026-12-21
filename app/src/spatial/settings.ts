import type { Biquad } from '../eq/biquad'
import { loadEarCorrection } from './earCorrection'
import { clampHeadCm, scaleItd, AVERAGE_HEAD_CM } from './headSize'
import { BASE_IDS, DEFAULT_EARS, blendSets, isBaseId } from './blend'
import { hrirVersion, loadHrirSet } from './hrir'
import { IMPORTED_ID } from './hrirStore'
import { XF_CUT_RANGE } from './stage'
import type { HeadTracking, HrtfProfile, SpatialMode, SpatialSettings, SpatialStageApi } from './types'

const KEY = 'spatial-v1'
export const SPATIAL_MODES: SpatialMode[] = ['off', 'crossfeed', 'speakers', 'room', 'deep', '360']
const TRACKING: HeadTracking[] = ['off', 'earbuds']
export const DEFAULT_SPATIAL: SpatialSettings = { mode: 'off', immersionStyle: 'speakers', hrirId: DEFAULT_EARS, baseId: 'generic', blendPct: 0, roomPct: 0, headTracking: 'off', headCm: null, headCmBy: null, xfAmount: 100, xfAngle: 30, xfCutHz: 700, earPct: 100, frontFollows: true, modeBeforeTracking: null, hrtfPicked: false, profiles: [{ id: 'you', name: 'You', hrirId: DEFAULT_EARS, baseId: 'generic', blendPct: 0, headCm: null, picked: false }], activeProfile: 'you' }
export const XF_AMOUNT_RANGE = [0, 150] as const
export const XF_ANGLE_RANGE = [30, 90] as const
export const EAR_PCT_RANGE = [0, 150] as const
const PCT_RANGE = [0, 100] as const
const inRange = (v: unknown, [lo, hi]: readonly [number, number], dflt: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt

/** Fills in defaults and drops anything unknown (an old or hand-edited save). */
export function sanitizeSpatial(v: unknown): SpatialSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<SpatialSettings>
  // §128: a saved camera / rough source is gone: tracking off, and the mode from before it comes back
  const dropped = o.headTracking !== undefined && !TRACKING.includes(o.headTracking as HeadTracking)
  // §134: Living Room is Narrow with the Room slider all the way up
  const unroom = (m: SpatialMode): SpatialMode => (m === 'room' ? 'speakers' : m)
  const before = SPATIAL_MODES.includes(o.modeBeforeTracking as SpatialMode) ? unroom(o.modeBeforeTracking as SpatialMode) : null
  const mode = dropped && before ? before : SPATIAL_MODES.includes(o.mode as SpatialMode) ? (o.mode as SpatialMode) : DEFAULT_SPATIAL.mode
  const head = cleanHead(o)
  const live: Omit<SpatialSettings, 'profiles' | 'activeProfile'> = {
    mode: unroom(mode),
    // a save from before this was kept: the style playing now
    immersionStyle: o.immersionStyle === 'deep' || o.immersionStyle === 'speakers' ? o.immersionStyle : mode === 'deep' ? 'deep' : 'speakers',
    ...head,
    roomPct: inRange(o.roomPct, PCT_RANGE, mode === 'room' || o.modeBeforeTracking === 'room' ? 100 : 0),
    headTracking: TRACKING.includes(o.headTracking as HeadTracking) ? (o.headTracking as HeadTracking) : DEFAULT_SPATIAL.headTracking,
    headCm: typeof o.headCm === 'number' && Number.isFinite(o.headCm) ? clampHeadCm(o.headCm) : null,
    headCmBy: typeof o.headCm === 'number' && Number.isFinite(o.headCm) && (o.headCmBy === 'you' || o.headCmBy === 'camera') ? o.headCmBy : null,
    xfAmount: inRange(o.xfAmount, XF_AMOUNT_RANGE, DEFAULT_SPATIAL.xfAmount),
    xfAngle: inRange(o.xfAngle, XF_ANGLE_RANGE, DEFAULT_SPATIAL.xfAngle),
    xfCutHz: inRange(o.xfCutHz, XF_CUT_RANGE, DEFAULT_SPATIAL.xfCutHz),
    earPct: inRange(o.earPct, EAR_PCT_RANGE, DEFAULT_SPATIAL.earPct),
    frontFollows: o.frontFollows !== false,
    modeBeforeTracking: dropped ? null : before,
    // a set other than the generic one was picked before this flag existed
    hrtfPicked: o.hrtfPicked === true || (o.hrtfPicked === undefined && typeof o.hrirId === 'string' && !!o.hrirId && o.hrirId !== 'generic'),
  }
  // §129: the listeners; a save from before profiles becomes one profile, "You", with today's head
  const list = (Array.isArray(o.profiles) ? o.profiles : []).flatMap(cleanProfile).filter((p, i, a) => a.findIndex((q) => q.id === p.id) === i)
  if (!list.length) list.push({ id: 'you', name: 'You', hrirId: live.hrirId, baseId: live.baseId, blendPct: live.blendPct, headCm: live.headCm, picked: live.hrtfPicked })
  const active = list.find((p) => p.id === o.activeProfile) ?? list[0]
  return syncProfile({ ...live, profiles: list, activeProfile: active.id })
}

/**
 * §134: the head as base + ears + blend. A save from before §134 keeps its sound: the generic set becomes the
 * FABIAN base with no ears blended in, any other set becomes those ears at 100 %.
 */
function cleanHead(o: { hrirId?: unknown; baseId?: unknown; blendPct?: unknown }): { hrirId: string; baseId: string; blendPct: number } {
  const raw = typeof o.hrirId === 'string' && o.hrirId ? o.hrirId : 'generic'
  const baseId = typeof o.baseId === 'string' && isBaseId(o.baseId) ? o.baseId : isBaseId(raw) ? raw : BASE_IDS[0]
  if (isBaseId(raw)) return { hrirId: DEFAULT_EARS, baseId, blendPct: o.blendPct === undefined ? 0 : inRange(o.blendPct, PCT_RANGE, 0) }
  return { hrirId: raw, baseId, blendPct: inRange(o.blendPct, PCT_RANGE, 100) }
}

/** §134: the one set whose tone the sound mostly has (for the EQ's HRTF tilt): the ears from halfway, else the base. */
export const soundHrirId = (s: Pick<SpatialSettings, 'hrirId' | 'baseId' | 'blendPct'>) => (s.hrirId === IMPORTED_ID || s.blendPct >= 50 ? s.hrirId : s.baseId)

const NAME_MAX = 24
const cleanName = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, NAME_MAX) : '')

function cleanProfile(v: unknown): HrtfProfile[] {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<HrtfProfile>
  const name = cleanName(p.name)
  if (typeof p.id !== 'string' || !p.id || !name) return []
  return [{
    id: p.id,
    name,
    ...cleanHead(p),
    headCm: typeof p.headCm === 'number' && Number.isFinite(p.headCm) ? clampHeadCm(p.headCm) : null,
    picked: p.picked === true,
  }]
}

/** The live HRTF values belong to the active profile: write them into it. */
function syncProfile(s: SpatialSettings): SpatialSettings {
  return { ...s, profiles: s.profiles.map((p) => (p.id === s.activeProfile ? { ...p, hrirId: s.hrirId, baseId: s.baseId, blendPct: s.blendPct, headCm: s.headCm, picked: s.hrtfPicked } : p)) }
}

export function loadSpatial(): SpatialSettings {
  try {
    return sanitizeSpatial(JSON.parse(localStorage.getItem(KEY) ?? 'null'))
  } catch {
    return { ...DEFAULT_SPATIAL }
  }
}

const listeners = new Set<(s: SpatialSettings) => void>()

/** Saves and tells every subscriber (players, settings screen). */
export function saveSpatial(s: SpatialSettings) {
  s = syncProfile(s)
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* ignore */ }
  for (const cb of [...listeners]) cb(s)
}

export function updateSpatial(patch: Partial<SpatialSettings>) {
  saveSpatial({ ...loadSpatial(), ...patch })
}

/** §129: listen as someone else: their HRTF set and head width take over at once. */
export function switchProfile(id: string) {
  const s = loadSpatial()
  const p = s.profiles.find((q) => q.id === id)
  if (!p || id === s.activeProfile) return
  saveSpatial({ ...s, activeProfile: id, hrirId: p.hrirId, baseId: p.baseId, blendPct: p.blendPct, headCm: p.headCm, headCmBy: p.headCm === null ? null : 'you', hrtfPicked: p.picked })
}

/** A new listener on the generic set, not yet chosen (so the test is asked for); becomes the active one. */
export function addProfile(name: string): string | null {
  const n = cleanName(name)
  if (!n) return null
  const s = loadSpatial()
  const id = `p${Date.now().toString(36)}`
  const p: HrtfProfile = { id, name: n, hrirId: DEFAULT_SPATIAL.hrirId, baseId: DEFAULT_SPATIAL.baseId, blendPct: DEFAULT_SPATIAL.blendPct, headCm: null, picked: false }
  saveSpatial({ ...s, profiles: [...s.profiles, p], activeProfile: id, hrirId: p.hrirId, baseId: p.baseId, blendPct: p.blendPct, headCm: null, headCmBy: null, hrtfPicked: false })
  return id
}

export function renameProfile(id: string, name: string) {
  const n = cleanName(name)
  const s = loadSpatial()
  if (n) saveSpatial({ ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, name: n } : p)) })
}

/** The last profile stays; deleting the active one switches to the first left. */
export function deleteProfile(id: string) {
  const s = loadSpatial()
  if (s.profiles.length <= 1) return
  const rest = s.profiles.filter((p) => p.id !== id)
  if (id !== s.activeProfile) return saveSpatial({ ...s, profiles: rest })
  const next = rest[0]
  saveSpatial({ ...s, profiles: rest, activeProfile: next.id, hrirId: next.hrirId, baseId: next.baseId, blendPct: next.blendPct, headCm: next.headCm, headCmBy: next.headCm === null ? null : 'you', hrtfPicked: next.picked })
}

/** §133: an HRTF is in the sound (virtual speakers, Deep, Living Room, 360), so the EQ must not add one too. */
export const hrtfInSound = (s: Pick<SpatialSettings, 'mode'>) => s.mode === 'speakers' || s.mode === 'room' || s.mode === 'deep' || s.mode === '360'

/** Subscribe to changes; returns the unsubscribe function. */
export function onSpatialChange(cb: (s: SpatialSettings) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** §134: the set the speakers play: an imported .sofa alone, else the clean base with the ears blended in. */
export async function headSet(s: Pick<SpatialSettings, 'hrirId' | 'baseId' | 'blendPct'>) {
  const base = await loadHrirSet(s.baseId).catch(() => loadHrirSet(DEFAULT_SPATIAL.baseId))
  if (s.hrirId === IMPORTED_ID) return loadHrirSet(IMPORTED_ID).catch(() => base)
  if (s.blendPct <= 0) return base
  const ears = await loadHrirSet(s.hrirId).catch(() => base)
  return blendSets(base, ears, s.blendPct / 100)
}

/**
 * Keeps a player's stage on the saved settings: applies them now and on every change, loading the
 * HRIR set when it changes (the stage stays dry until a set has arrived). Returns the unsubscribe.
 */
export function followSpatialSettings(stage: SpatialStageApi, no360 = false): () => void {
  let hrirId = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const apply = (s: SpatialSettings) => {
    // the version changes when a set is replaced under the same id (a new SOFA import)
    const want = `${s.hrirId}#${hrirVersion(s.hrirId)}#${s.headCm ?? ''}#${s.baseId}#${s.blendPct}`
    if (s.mode !== 'off' && s.mode !== 'crossfeed' && want !== hrirId) {
      const first = !hrirId
      hrirId = want
      clearTimeout(timer)
      // §134: a slider drag (3D, width) rebuilds the set once it rests
      timer = setTimeout(() => {
        headSet(s)
          .then((set) => {
            // your head width moves the far ear's timing (headSize.ts); average leaves the set as measured
            if (hrirId === want) stage.setHrir(scaleItd(set, (s.headCm ?? AVERAGE_HEAD_CM) / AVERAGE_HEAD_CM))
          })
          .catch(() => {
            if (hrirId === want) hrirId = ''
          })
      }, first ? 0 : 150)
    }
    stage.setCrossfeed?.(s.xfAmount, s.xfAngle, s.xfCutHz)
    stage.setRoom?.(s.roomPct / 100)
    if (earFilters && s.earPct !== earPct) {
      earPct = s.earPct
      stage.setEarCorrection?.(earFilters.map((f) => ({ ...f, gain: (f.gain * earPct) / 100 })))
    }
    // the tournament's own player stays at Speakers: a second 360 upmix next to the main one costs too much (audit)
    stage.setMode(no360 && s.mode === '360' ? 'speakers' : s.mode)
  }
  // the virtual speakers' ear-gain correction: fetched once, scaled by earPct
  let earFilters: Biquad[] | null = null
  let earPct = -1
  void loadEarCorrection().then((f) => {
    earFilters = f
    if (f) apply(loadSpatial())
  })
  apply(loadSpatial())
  const off = onSpatialChange(apply)
  return () => {
    clearTimeout(timer)
    off()
  }
}
