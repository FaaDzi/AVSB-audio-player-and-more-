/**
 * Starts and stops head tracking (the earbuds' own sensors, §128) from the saved SpatialSettings and feeds the head yaw into
 * every registered SpatialStage (plan §32 phases 4–5). Tracking only runs while headTracking is on,
 * the spatial mode has virtual speakers ('speakers' or 'room') and the app is visible.
 */
import { useSyncExternalStore } from 'react'
import { loadSpatial, onSpatialChange, updateSpatial } from '../spatial/settings'
import type { HeadTracking, SpatialSettings, SpatialStageApi } from '../spatial/types'
import { createBudsTracker, type BudsTracker } from './buds'
import { STILL_DEG } from './budsMath'

/** 360 mode: the front only follows a turn bigger than this (a chair, not a glance at an instrument). */
const BIG_TURN_DEG = 60

/** Into (−180, 180]. */
function wrap(deg: number): number {
  const d = ((((deg + 180) % 360) + 360) % 360) - 180
  return d === -180 ? 180 : d
}

export interface HeadTrackState {
  status: 'off' | 'starting' | 'on'
  kind: HeadTracking
  /** Clamped yaw in degrees (+ = turned left), as sent to the stages. */
  yaw: number
  /** The earbuds are in the ears (false while out: the speakers ease back to the front). */
  face: boolean
  /** Why the last start failed; tracking is switched off when it does. */
  error: string | null
}

type StageList = () => Pick<SpatialStageApi, 'setHeadYaw'>[]

let state: HeadTrackState = { status: 'off', kind: 'off', yaw: 0, face: false, error: null }
const stateListeners = new Set<() => void>()
const providers = new Set<StageList>()
let tracker: BudsTracker | null = null
let unPose: (() => void) | null = null
let unSpatial: (() => void) | null = null
/** A failed start is switching tracking off: its error stays on screen. */
let failedOff = false

function setState(patch: Partial<HeadTrackState>) {
  state = { ...state, ...patch }
  for (const cb of [...stateListeners]) cb()
}

function sendYaw(yaw: number) {
  for (const list of providers) for (const st of list()) st.setHeadYaw(yaw)
}

const wanted = (s: SpatialSettings) =>
  s.headTracking !== 'off' && (s.mode === 'speakers' || s.mode === 'room' || s.mode === 'deep' || s.mode === '360') && providers.size > 0 && !document.hidden

function stopTracker() {
  unPose?.()
  unPose = null
  tracker?.stop()
  tracker = null
}

function apply(s: SpatialSettings = loadSpatial()) {
  if (!wanted(s)) {
    if (tracker || state.status !== 'off') {
      stopTracker()
      sendYaw(0)
      setState({ status: 'off', kind: 'off', yaw: 0, face: false })
    }
    // switched off by hand: an old note goes with it (not when a failed start switched it off: that error stays)
    if (s.headTracking === 'off' && state.error && !failedOff) setState({ error: null })
    failedOff = false
    return
  }
  const kind = s.headTracking as Exclude<HeadTracking, 'off'>
  // 360: only a big turn (a chair) moves the front, so looking toward an instrument keeps it there
  const follow = (t: BudsTracker | null) => {
    t?.setFollow(s.frontFollows ? (s.mode === '360' ? BIG_TURN_DEG : STILL_DEG) : null)
  }
  if (tracker) return follow(tracker)
  const t = createBudsTracker()
  follow(t)
  tracker = t
  let lastUi = 0
  unPose = t.onPose((p) => {
    // the earbuds' own sensor goes all the way round
    const yaw = wrap(p.yaw)
    sendYaw(yaw)
    // the readout doesn't need every frame
    if (p.t - lastUi >= 66 || t.faceVisible !== state.face) {
      lastUi = p.t
      setState({ yaw, face: t.faceVisible })
    }
  })
  setState({ status: 'starting', kind, error: null, face: false })
  void (async () => {
    try {
      await t.start()
      if (tracker === t) setState({ status: 'on' })
    } catch (e) {
      if (tracker !== t) return
      stopTracker()
      sendYaw(0)
      const error = e instanceof Error ? e.message : String(e)
      setState({ status: 'off', kind: 'off', yaw: 0, face: false, error })
      // §128: no sensors, no tracking: it switches off and the note says why
      failedOff = true
      updateSpatial({ headTracking: 'off' })
    }
  })()
}

const onVisibility = () => apply()

/**
 * Keep head tracking running for these stages (call once per player or once with both; the
 * tracker is shared). Returns the unsubscribe; tracking stops when the last one unsubscribes.
 */
export function followHeadTracking(stages: StageList): () => void {
  providers.add(stages)
  if (!unSpatial) {
    unSpatial = onSpatialChange(apply)
    document.addEventListener('visibilitychange', onVisibility)
  }
  apply()
  return () => {
    if (!providers.delete(stages)) return
    for (const st of stages()) st.setHeadYaw(0)
    if (!providers.size) {
      unSpatial?.()
      unSpatial = null
      document.removeEventListener('visibilitychange', onVisibility)
    }
    apply()
  }
}

/** The running earbuds tracker (for its calibration), or null when tracking isn't from earbuds. */
export function earbudsTracker(): BudsTracker | null {
  return tracker
}

/** Make the current head direction straight ahead. */
export function recenterHeadTracking() {
  tracker?.recenter()
}

export function getHeadTrackState(): HeadTrackState {
  return state
}

export function onHeadTrackState(cb: () => void): () => void {
  stateListeners.add(cb)
  return () => stateListeners.delete(cb)
}

/** Live tracking state for the settings panel. */
export function useHeadTracking(): HeadTrackState {
  return useSyncExternalStore(onHeadTrackState, getHeadTrackState)
}
