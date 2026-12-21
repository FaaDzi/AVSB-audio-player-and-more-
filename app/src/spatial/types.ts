/**
 * Shared contract for the spatial mode (plan §32, phases 2–5). Phase 2 implements the stage,
 * phase 3 adds HRTF choice, phases 4–5 feed head poses into it. Keep this file small and stable.
 *
 * Signal path: both players insert the stage right before their L/R balance split:
 *   ABPlayer:      … convolvers ─ master ─ [SpatialStage] ─ balance ─ destination
 *   GalleryPlayer: … volume/limiter ─ analyser ─ [SpatialStage] ─ balance ─ destination
 * With mode 'off' the stage is a straight wire, so nothing changes for anyone who never turns it on.
 */

/** Off (default), crossfeed only, two virtual speakers at ±30° (Immersion: Narrow), the speakers in a small room,
 * the speakers with the ambience moved behind (Immersion: Deep), or 360 (gear with head sensors). */
export type SpatialMode = 'off' | 'crossfeed' | 'speakers' | 'room' | 'deep' | '360'

/**
 * One listener's head-related impulse responses on the horizontal plane (elevation 0), already
 * diffuse-field equalised (so the outer-ear resonance isn't counted twice on top of an IEM target).
 * `ring[i]` is the source at azimuth `i * stepDeg` degrees, counter-clockwise from straight ahead
 * (90 = left), as heard at the left and right ear.
 */
export interface HrirSet {
  id: string
  name: string
  /** Where it comes from and its licence, for the credits line. */
  source: string
  sampleRate: number
  stepDeg: number
  ring: { left: Float32Array; right: Float32Array }[]
}

/** Head orientation in degrees: yaw + = turned left, pitch + = looking up, roll + = tilted right. */
export interface HeadPose {
  yaw: number
  pitch: number
  roll: number
  /** performance.now() when the pose was measured (for latency accounting). */
  t: number
}

/** A source of head poses (the earbuds' sensors). Poses are relative to the last recentre. */
export interface HeadTracker {
  readonly kind: 'earbuds'
  /** Asks for the camera/sensor if needed; rejects with a readable message when unavailable. */
  start(): Promise<void>
  stop(): void
  /** Make the current direction "straight ahead". */
  recenter(): void
  /** Subscribe to poses; returns the unsubscribe function. */
  onPose(cb: (p: HeadPose) => void): () => void
}

/** The interface the players see. */
export interface SpatialStageApi {
  readonly input: AudioNode
  readonly output: AudioNode
  readonly mode: SpatialMode
  setMode(mode: SpatialMode): void
  setHrir(set: HrirSet): void
  /** The ear-gain correction in front of the virtual speakers (spatial/earCorrection.ts). */
  setEarCorrection?(filters: import('../eq/biquad').Biquad[]): void
  /** Head yaw in degrees (from a HeadTracker); the virtual speakers turn the opposite way so they stay put. */
  setHeadYaw(deg: number): void
  /** Crossfeed amount (%) and speaker angle (°); see SpatialSettings. */
  setCrossfeed?(amountPct: number, angleDeg: number, cutHz?: number): void
  /** §132: below this many Hz the song skips Immersion (0 = off). */
  setBassBypass?(hz: number): void
  /** §134: how much of the small room plays with the speakers (0–1); Living Room mode plays it all. */
  setRoom?(amount: number): void
}

/** §128: head tracking only from gear with its own head sensors (Android); camera and rough estimation were removed. */
export type HeadTracking = 'off' | 'earbuds'

/** What is saved (localStorage) and stored with each match result while spatial mode is on. */
export interface SpatialSettings {
  mode: SpatialMode
  /** The Immersion style last picked (Narrow / Deep): turning Immersion on again brings it back. */
  immersionStyle: 'speakers' | 'deep'
  /** §134: the real ears blended in by "Clean ↔ 3D" (any set id), or the imported .sofa, which then plays alone. */
  hrirId: string
  /** §134: the clean dummy head the sound starts from ('generic' = FABIAN, 'sadie-ku100'). */
  baseId: string
  /** §134 "Clean ↔ 3D": how far from the clean base toward the real ears (0–100). */
  blendPct: number
  /** §134: how much of the small room plays with Narrow and Deep (0–100; Deep scales it to DEEP_ROOM_MAX). */
  roomPct: number
  headTracking: HeadTracking
  /** Head width (cm) the virtual speakers' ITD is scaled to (spatial/headSize.ts); null = average. */
  headCm: number | null
  /** Who set headCm: you (slider) or the camera (measured while head tracking ran). The camera never overrides you. */
  headCmBy: 'you' | 'camera' | null
  /** Crossfeed amount, % of bs2b's default level (0–150; 100 = bs2b default), CanOpener style (§52.5). */
  xfAmount: number
  /** Crossfeed angle: where the imagined speakers stand (30–90°); sets the crossfed path's delay. */
  xfAngle: number
  /** Crossfeed low-pass cutoff (Hz, 400–1400; bs2b's default 700). */
  xfCutHz: number
  /** How much of the virtual speakers' ear-gain correction applies (%, 0–150; 100 = as measured). */
  earPct: number
  /** Head tracking: after facing a new way for a while, that becomes the front (turning a chair). In "360" only
   * big turns do, so looking at an instrument stays put (§104 D). */
  frontFollows: boolean
  /** §106 A: the stage mode from before head tracking moved it to Speakers (Crossfeed / Off); back when tracking goes off. */
  modeBeforeTracking: SpatialMode | null
  /** §128: the HRTF was chosen (the test, the list, a .sofa, or "Keep Generic"); until then Immersion asks once. */
  hrtfPicked: boolean
  /** §129: the people who listen here, each with their own head; `hrirId` / `headCm` / `hrtfPicked` are the active one's. */
  profiles: HrtfProfile[]
  activeProfile: string
}

/** §129: one listener's head: the HRTF set and head width picked for them. */
export interface HrtfProfile {
  id: string
  name: string
  hrirId: string
  baseId: string
  blendPct: number
  headCm: number | null
  picked: boolean
}
