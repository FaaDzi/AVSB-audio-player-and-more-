import { useMusicHold } from '../audio/duck'
import { useEffect, useMemo, useRef, useState } from 'react'
import { pinkNoise } from '../audio/noise'
import { AbCards, RoundDots } from '../components/AbCards'
import { sfx } from '../audio/sfx'
import { measureLoudness, songGainDb } from '../audio/smartVolume'
import type { LibrarySong, SongManifest } from '../songs/library'
import { createRoundSource } from '../songs/rounds'
import { logLine } from '../shell/logs'
import { TuneSliders } from '../shell/sound/TuneSliders'
import { isBaseId } from './blend'
import { AVERAGE_HEAD_CM, scaleItd } from './headSize'
import { loadHrirIndex, loadHrirSet, type HrirIndexEntry } from './hrir'
import { IMPORTED_ID } from './hrirStore'
import { answerSound, answerSoundTap, soundPair, soundProgress, soundTrial, startSoundTest, TAP_SPOTS, type SoundTest } from './knockout'
import { SphereView } from './SphereView'
import { headSet, loadSpatial, onSpatialChange, updateSpatial } from './settings'
import { SpatialStage } from './stage'
import type { HrirSet, SpatialMode, SpatialSettings } from './types'
import { speakerOut } from '../audio/speakerGuard'
import { registerAudioContext } from '../platform'

const SWITCH_S = 0.03
/** §133: how long the comfort check plays your songs before asking (owner: 5 minutes). */
const COMFORT_S = 300
/** §133: how long a tap shows next to where the sound really was, before the next burst. */
const TAP_SHOW_MS = 800

/**
 * The picker's own little graph: one clip into two spatial stages (virtual speakers), one per candidate, and a
 * crossfade between them for the blind A/B. The stages level-match themselves, so neither side wins by being louder.
 */
class PickerAudio {
  private ctx: AudioContext
  private input: GainNode
  private stages: [SpatialStage, SpatialStage]
  private gains: [GainNode, GainNode]
  private out: DynamicsCompressorNode
  private src: AudioBufferSourceNode | null = null
  private unregister: () => void

  constructor(ctx: AudioContext) {
    this.ctx = ctx
    this.input = ctx.createGain()
    this.out = ctx.createDynamicsCompressor()
    this.out.threshold.value = -1
    this.out.knee.value = 2
    this.out.ratio.value = 20
    this.stages = [new SpatialStage(ctx), new SpatialStage(ctx)]
    this.gains = [ctx.createGain(), ctx.createGain()]
    this.stages.forEach((s, i) => {
      s.setMode('speakers')
      this.gains[i].gain.value = i === 0 ? 1 : 0
      this.input.connect(s.input)
      s.output.connect(this.gains[i]).connect(this.out)
    })
    this.out.connect(speakerOut(ctx))
    // the paused app player leaves the shared context "quiet"; without this it is put to rest mid-test (sound cuts out)
    this.unregister = registerAudioContext(ctx, this)
  }

  get playing() {
    return !!this.src
  }

  /** The sound at `az` (degrees, + = left): the speaker pair turned, so its phantom centre sits there. */
  setAzimuth(az: number) {
    this.stages.forEach((s) => s.setHeadYaw(-az))
  }

  /** §134: after the taps the stages play your style and room. */
  setLook(mode: SpatialMode, room: number) {
    this.stages.forEach((s) => {
      s.setMode(mode)
      s.setRoom(room)
    })
  }

  setSets(a: HrirSet, b: HrirSet) {
    this.stages[0].setHrir(a)
    this.stages[1].setHrir(b)
  }

  select(i: number) {
    const t = this.ctx.currentTime
    this.gains.forEach((g, j) => {
      g.gain.cancelScheduledValues(t)
      g.gain.setValueAtTime(g.gain.value, t)
      g.gain.linearRampToValueAtTime(i === j ? 1 : 0, t + SWITCH_S)
    })
  }

  /** `onEnded` (no loop): called when the clip has played through. */
  play(buffer: AudioBuffer, levelDb: number, onEnded?: () => void) {
    this.stop()
    void this.ctx.resume()
    this.input.gain.value = 10 ** (levelDb / 20)
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.loop = !onEnded
    if (onEnded) src.onended = () => this.src === src && (this.src = null, onEnded())
    src.connect(this.input)
    src.start()
    this.src = src
  }

  stop() {
    if (!this.src) return
    const src = this.src
    this.src = null
    try {
      src.stop()
    } catch {
      /* already stopped */
    }
    src.disconnect()
  }

  dispose() {
    this.stop()
    this.unregister()
    this.out.disconnect()
  }
}

interface Clip {
  buffer: AudioBuffer
  title: string
  levelDb: number
}

/** Both channels as their average: the song as one source in the middle. */
function monoClip(b: AudioBuffer): AudioBuffer {
  const out = new AudioBuffer({ length: b.length, numberOfChannels: 2, sampleRate: b.sampleRate })
  const mid = new Float32Array(b.length)
  for (let c = 0; c < b.numberOfChannels; c++) {
    const ch = b.getChannelData(c)
    for (let i = 0; i < b.length; i++) mid[i] += ch[i] / b.numberOfChannels
  }
  out.copyToChannel(mid, 0)
  out.copyToChannel(mid, 1)
  return out
}

/** Mono pink noise: one phantom source, the easiest thing to judge "in front" on. */
function noiseClip(ctx: AudioContext): AudioBuffer {
  const buf = pinkNoise(ctx, 10)
  buf.copyToChannel(buf.getChannelData(0), 1)
  return buf
}

/** §133: the "where is it" sound: 250 ms of mono pink noise and 150 ms of quiet, looped. Bursts are easier to place. */
function burstClip(ctx: AudioContext): Clip {
  const sr = ctx.sampleRate
  const noise = pinkNoise(ctx, 1).getChannelData(0)
  const buf = ctx.createBuffer(2, Math.round(0.4 * sr), sr)
  const on = Math.round(0.25 * sr)
  const fade = Math.round(0.01 * sr)
  const d = new Float32Array(buf.length)
  for (let i = 0; i < on; i++) d[i] = noise[i] * Math.min(1, i / fade, (on - i) / fade)
  buf.copyToChannel(d, 0)
  buf.copyToChannel(d, 1)
  return { buffer: buf, title: 'Noise bursts', levelDb: songGainDb(measureLoudness([d, d], sr)) }
}

const loudness = (buffer: AudioBuffer) =>
  songGainDb(measureLoudness(Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), buffer.sampleRate))

export interface HrtfPickerProps {
  /** Any app player: its context is used and it is paused while the picker plays. */
  player: { ctx: AudioContext; pause(): void }
  /** Songs for the clip; empty → pink noise. */
  library: LibrarySong[]
  manifest: SongManifest
  /** Called when the whole test (A/B, taps, fine-tune, comfort check) is done; the sound is already saved. */
  onPick: () => void
  /** §107 G: a clip of one of your songs (a different one per attempt); null → pink noise. Used over `library`. */
  loadClip?: (attempt: number) => Promise<{ buffer: AudioBuffer; title: string } | null>
}

/** After the taps (§133/§134): fine-tune, the 5-minute listen, then the comfort questions. */
type After = 'tune' | 'listen' | 'rate'
interface Rating { pressure: number; outside: number; front: number; comfortable: number }

/**
 * §134 Find your sound: one A/B between the clean dummy heads, a short knockout over the real-ear group heads,
 * "where is it" taps (the clean base against the ears) that set where Clean ↔ 3D starts, then the sliders with
 * your songs and a 5-minute comfort check.
 */
export function HrtfPicker(props: HrtfPickerProps) {
  const { player } = props
  const [index, setIndex] = useState<HrirIndexEntry[] | null>(null)
  const [test, setTest] = useState<SoundTest | null>(null)
  const [flip, setFlip] = useState(false)
  const [active, setActive] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [after, setAfter] = useState<After | null>(null)
  useMusicHold(playing || test !== null)
  const [clip, setClip] = useState<Clip | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // §107: what the A/B plays; your songs when there are some to play
  const [sound, setSound] = useState<'music' | 'noise'>('music')
  const audio = useRef<PickerAudio | null>(null)
  // §129: which sides were heard in this pick (Pick waits for both)
  const [heard, setHeard] = useState<[boolean, boolean]>([false, false])
  // §133: the last tap and where that burst really was, shown for a moment
  const [shown, setShown] = useState<{ tapped: number; az: number } | null>(null)
  const [left, setLeft] = useState(COMFORT_S)
  const [rating, setRating] = useState<Rating>({ pressure: 0, outside: 5, front: 5, comfortable: 5 })
  const [spatial, setSpatial] = useState<SpatialSettings>(loadSpatial)
  useEffect(() => onSpatialChange(setSpatial), [])

  useEffect(() => {
    loadHrirIndex().then(setIndex, (e) => setError(String(e?.message ?? e)))
    return () => {
      audio.current?.dispose()
      audio.current = null
    }
  }, [])

  const bases = useMemo(() => (index ?? []).filter((e) => isBaseId(e.id)).map((e) => e.id), [index])
  // the real-ear group heads (scripts/build_hrirs.py): the most different ears, a few picks apart
  const ears = useMemo(() => (index ?? []).filter((e) => !isBaseId(e.id) && (e.group ?? e.id) === e.id).map((e) => e.id), [index])
  const nameOf = (id: string) => index?.find((e) => e.id === id)?.name ?? id

  const source = useMemo(
    () => createRoundSource({ ctx: player.ctx, library: props.library, manifest: props.manifest, heardBy: {}, entrants: ['hrtf-a', 'hrtf-b'] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [player, props.library],
  )

  const running = !!test && test.blendPct === null
  const trial = test ? soundTrial(test) : null
  const tapping = !!test?.taps && running

  /** A song clip (stereo), or pink noise when there are none. */
  const fetchClip = (n: number): Promise<{ buffer: AudioBuffer; title: string }> => {
    const noise = () => ({ buffer: noiseClip(player.ctx), title: 'Pink noise' })
    if (sound === 'noise') return Promise.resolve(noise())
    if (props.loadClip) return props.loadClip(n).then((c) => c ?? noise())
    if (!props.library.length) return Promise.resolve(noise())
    return source.getRound(0, n).then((a) => ({ buffer: a.buffer, title: a.title }))
  }

  // the A/B clip: one song for the whole test ("Another song" swaps it), folded to mono so it sits in front
  useEffect(() => {
    if (!running || tapping) return
    let cancelled = false
    setClip(null)
    fetchClip(attempt).then(
      (c) => {
        if (cancelled) return
        const buffer = c.buffer.numberOfChannels > 1 ? monoClip(c.buffer) : c.buffer
        setClip({ buffer, title: c.title, levelDb: loudness(buffer) })
      },
      (e) => !cancelled && setError(String(e?.message ?? e)),
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, tapping, attempt, source, sound])

  // keep playing the new clip if the old one was playing
  useEffect(() => {
    if (clip && audio.current?.playing && !after) audio.current.play(clip.buffer, clip.levelDb)
  }, [clip]) // eslint-disable-line react-hooks/exhaustive-deps

  // the sets on the two stages: A/B: A is pair[flip ? 1 : 0]; taps: stage 0 the clean base, 1 the ears
  const pair = test ? (test.taps ? ([test.base!, test.ears!] as [string, string]) : soundPair(test)) : null
  const pairKey = pair && running ? `${pair[0]}|${pair[1]}|${tapping ? 'taps' : flip}` : ''
  useEffect(() => {
    if (!pair || !pairKey) return
    let cancelled = false
    setReady(false)
    const ab = tapping ? pair : flip ? [pair[1], pair[0]] : pair
    Promise.all([loadHrirSet(ab[0]), loadHrirSet(ab[1])]).then(
      ([a, b]) => {
        if (cancelled) return
        audio.current?.setSets(a, b)
        setReady(true)
      },
      (e) => !cancelled && setError(String(e?.message ?? e)),
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairKey])

  const stopAudio = () => {
    audio.current?.stop()
    setPlaying(false)
  }

  const start = () => {
    if (!ears.length) return
    sfx.playStamp()
    player.pause()
    audio.current ??= new PickerAudio(player.ctx)
    audio.current.setLook('speakers', 0)
    audio.current.select(0)
    audio.current.setAzimuth(0)
    setActive(0)
    setFlip(Math.random() < 0.5)
    setError(null)
    setAfter(null)
    setTest(startSoundTest(bases, ears))
  }

  const toggle = () => {
    if (!clip || !audio.current) return
    if (audio.current.playing) stopAudio()
    else {
      player.pause()
      audio.current.play(clip.buffer, clip.levelDb)
      setPlaying(true)
    }
  }

  const hear = (i: number) => {
    audio.current?.select(i)
    setActive(i)
  }

  /** Card `i` was picked, or null for "Same". */
  const answer = (i: number | null) => {
    if (!test || !pair || tapping) return
    sfx.playPop()
    const a = flip ? 1 : 0
    const next = answerSound(test, i === null ? null : pair[i === 0 ? a : 1 - a], ears)
    setTest(next)
    if (next.taps) {
      stopAudio()
      return
    }
    setFlip(Math.random() < 0.5)
    hear(0)
  }

  // the taps: each burst plays from its place through its side until you tap; nothing shows where it is
  useEffect(() => {
    const a = audio.current
    if (!a || !ready || !trial || shown) return
    player.pause()
    const burst = burstClip(player.ctx)
    a.select(trial.side)
    a.setAzimuth(trial.az)
    a.play(burst.buffer, burst.levelDb)
    setPlaying(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, trial, shown])

  const tap = (az: number) => {
    if (!test || !trial || shown) return
    sfx.playPop()
    stopAudio()
    setShown({ tapped: az, az: trial.az })
    window.setTimeout(() => {
      setShown(null)
      const next = answerSoundTap(test, az)
      setTest(next)
      if (next.blendPct !== null) finish(next)
    }, TAP_SHOW_MS)
  }

  /** The taps are done: save base, ears and where 3D starts, then the sliders. */
  const finish = (t: SoundTest) => {
    const errs = t.taps!.trials.map((x, i) => `${x.side ? 'ears' : 'base'}@${x.az}:${Math.round(t.taps!.errs[i])}`).join(' ')
    logLine('INFO', 'Player', `HRTF test: base ${t.base}, ears ${t.ears}, 3D ${t.blendPct}%; taps ${errs}`)
    updateSpatial({ baseId: t.base!, hrirId: t.ears!, blendPct: t.blendPct!, hrtfPicked: true })
    setAfter('tune')
  }

  const keepCurrent = () => {
    stopAudio()
    setTest(null)
    setAfter(null)
  }

  // after the taps: your sound as saved (the sliders write it), alone on stage 0, in your style
  const lookKey = `${spatial.baseId}|${spatial.hrirId}|${spatial.blendPct}|${spatial.headCm}`
  useEffect(() => {
    const a = audio.current
    if (!a || !after) return
    let cancelled = false
    const id = window.setTimeout(() => {
      headSet(spatial).then((set) => {
        if (cancelled) return
        const s = scaleItd(set, (spatial.headCm ?? AVERAGE_HEAD_CM) / AVERAGE_HEAD_CM)
        a.setSets(s, s)
        a.select(0)
        a.setAzimuth(0)
      }, (e) => !cancelled && setError(String(e?.message ?? e)))
    }, 150) // a slider drag rebuilds the set once it rests
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [lookKey, !!after]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (after) audio.current?.setLook(spatial.mode === 'deep' ? 'deep' : 'speakers', spatial.roomPct / 100)
  }, [after, spatial.mode, spatial.roomPct])

  // tune and listen: your songs in stereo, one after another
  const songNo = useRef(0)
  /** Bumped to end a run of songs (a newer run, or leaving the step). */
  const songRun = useRef(0)
  const playSongs = () => {
    if (!audio.current) return
    player.pause()
    const run = ++songRun.current
    const next = () =>
      fetchClip(attempt + 1 + songNo.current++).then((c) => {
        if (run !== songRun.current || !audio.current) return
        const levelDb = loudness(c.buffer)
        setClip({ buffer: c.buffer, title: c.title, levelDb })
        audio.current.play(c.buffer, levelDb, () => void next())
      }, (e) => setError(String(e?.message ?? e)))
    setPlaying(true)
    void next()
  }

  const listening = after === 'tune' || after === 'listen'
  useEffect(() => {
    if (!listening) return
    playSongs()
    return () => {
      songRun.current++
      stopAudio()
    }
  }, [listening]) // eslint-disable-line react-hooks/exhaustive-deps

  // the comfort listen counts down, then asks; `round` restarts it after "Less 3D, less room"
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (after !== 'listen') return
    setLeft(COMFORT_S)
    const t0 = performance.now()
    const id = window.setInterval(() => {
      const l = Math.max(0, COMFORT_S - Math.round((performance.now() - t0) / 1000))
      setLeft(l)
      if (!l) setAfter('rate')
    }, 1000)
    return () => window.clearInterval(id)
  }, [after, round])

  const toListen = () => {
    logLine('INFO', 'Player', `HRTF test: tuned 3D ${spatial.blendPct}% (${spatial.hrirId}), room ${spatial.roomPct}%, width ${spatial.headCm ?? AVERAGE_HEAD_CM} cm`)
    setAfter('listen')
  }

  const logRating = () =>
    logLine('INFO', 'Player', `HRTF comfort: ${spatial.baseId} + ${spatial.hrirId} ${spatial.blendPct}%, room ${spatial.roomPct}%: pressure ${rating.pressure}/10, outside ${rating.outside}, front ${rating.front}, comfortable ${rating.comfortable}`)

  const keep = () => {
    logRating()
    stopAudio()
    setAfter(null)
    setTest(null)
    props.onPick()
  }

  /** Too much pressure: 20 points less of both, and listen again. */
  const less = () => {
    logRating()
    updateSpatial({ blendPct: Math.max(0, spatial.blendPct - 20), roomPct: Math.max(0, spatial.roomPct - 20) })
    setRating({ pressure: 0, outside: 5, front: 5, comfortable: 5 })
    setRound((r) => r + 1)
    setAfter('listen')
  }

  const progress = test ? soundProgress(test, bases.length, ears.length) : null

  // a new pair: both sides unheard again; the side that's playing counts as heard (A starts playing on its own)
  useEffect(() => setHeard([false, false]), [pairKey])
  useEffect(() => {
    if (playing) setHeard((h) => (active === 0 ? [true, h[1]] : [h[0], true]))
  }, [playing, active, pairKey])
  // A/B: the sound sits straight ahead
  useEffect(() => {
    if (ready && running && !tapping) audio.current?.setAzimuth(0)
  }, [ready, running, tapping])

  const slider = (label: string, key: keyof Rating, low: string, high: string) => (
    <label className="selftest-rate">
      <span>{label}: <b>{rating[key]}</b></span>
      <input type="range" className="ms-slider" min={0} max={10} step={1} value={rating[key]} aria-label={label}
        onChange={(e) => setRating((r) => ({ ...r, [key]: Number(e.target.value) }))} />
      <span className="selftest-ends muted small"><span>{low}</span><span>{high}</span></span>
    </label>
  )

  if (after) {
    const mmss = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
    return (
      <div className="selftest">
        <div className="selftest-round">
          <SphereView dots={[30, -30]} ring={playing ? 0 : null} />
          {after === 'tune' && (
            <>
              <p className="selftest-step">Tune it with your song playing: <b>more 3D</b> puts it in front, <b>more room</b> puts it outside your head.</p>
              <TuneSliders spatial={spatial} />
              <div className="selftest-controls">
                <button type="button" className="ms-btn primary" onClick={toListen}>Next: comfort check</button>
              </div>
            </>
          )}
          {after === 'listen' && (
            <>
              <p className="selftest-step">Listen for a while, as you normally would. Notice any <b>pressure, pinching or dizziness</b>.</p>
              <p className="selftest-timer">{mmss}</p>
              <div className="selftest-controls">
                <button type="button" className="ms-btn tonal" onClick={() => setAfter('rate')}>I've heard enough</button>
              </div>
            </>
          )}
          {after === 'rate' && (
            <>
              {slider('Pressure, pinching or dizziness', 'pressure', 'None', "Can't bear it")}
              {slider('Outside my head', 'outside', 'Inside', 'Out in the room')}
              {slider('In front of me', 'front', 'Above or behind', 'Straight ahead')}
              {slider('Comfortable', 'comfortable', 'Tiring', 'Easy for hours')}
              <div className="selftest-controls">
                {rating.pressure >= 4 && (spatial.blendPct > 0 || spatial.roomPct > 0) && (
                  <button type="button" className="ms-btn tonal" onClick={less}>Less 3D, less room</button>
                )}
                <button type="button" className="ms-btn primary" onClick={keep}>Keep this sound</button>
              </div>
            </>
          )}
          {clip && <span className="muted small">{clip.title}</span>}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    )
  }

  return (
    <div className="selftest">
      {running && progress ? (
        <div className="selftest-round">
          <RoundDots round={progress.done + 1} of={progress.of} />
          {tapping ? (
            <>
              <p className="selftest-step">
                <b>Where is it?</b> Tap where you hear the bursts{shown ? '' : ', front, side or behind'}.
              </p>
              <SphereView dots={shown ? [shown.az] : []} spots={TAP_SPOTS} tapped={shown?.tapped ?? null} ring={null} onTap={tap} />
              <p className="muted small">{shown ? (shown.tapped === shown.az ? 'Spot on.' : 'The dot is where it was.') : 'Each burst is the clean head or the real ears, in random order.'}</p>
            </>
          ) : (
            <>
              <p className="selftest-step">
                {test!.step === 'base'
                  ? <>Listen to both. Which one sounds more <b>natural</b>?</>
                  : <>Listen to both. Which one sounds more <b>out in the room, straight in front of you</b>?</>}
              </p>
              <SphereView dots={[0]} size={1.35} ring={playing ? 0 : null} />
              <div className="selftest-controls">
                <button type="button" className="ms-btn primary" disabled={!clip || !ready} onClick={toggle}>
                  {playing ? '■ Pause' : '▶ Play'}
                </button>
                {clip && <span className="muted small">{clip.title}</span>}
              </div>
              <AbCards
                labels={['A', 'B']}
                active={active}
                playing={playing}
                disabled={!ready}
                onListen={(i) => {
                  hear(i)
                  if (!audio.current?.playing) toggle()
                }}
                onPick={answer}
                pickDisabled={!heard[0] || !heard[1]}
                pickText={(l) => `Pick ${l}`}
              />
            </>
          )}
          <div className="selftest-controls">
            {!tapping && sound === 'music' && (props.library.length > 0 || props.loadClip) && (
              <button type="button" className="ms-btn tonal" onClick={() => setAttempt((a) => a + 1)}>
                Another song
              </button>
            )}
            {/* §91 E5: when the two can't be told apart; the first of the pair goes on */}
            {!tapping && (
              <button type="button" className="ms-btn tonal" disabled={!ready} onClick={() => answer(null)}>
                Same
              </button>
            )}
            <button type="button" className="ms-btn tonal" onClick={keepCurrent}>
              Keep my sound
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="selftest-result">
            <strong>{nameOf(spatial.baseId)}{spatial.blendPct > 0 && spatial.hrirId !== IMPORTED_ID ? ` + ${nameOf(spatial.hrirId)} at ${spatial.blendPct}%` : ''}</strong>
            <button type="button" className="ms-btn primary" disabled={!ears.length} onClick={start}>
              Start: about 2½ minutes
            </button>
            <p className="muted small">{bases.length > 1 ? 1 : 0} + {Math.max(0, ears.length - 1)} picks and {2 * TAP_SPOTS.length} taps, then the sliders and a 5-minute comfort check.</p>
          </div>
          {/* §107: SOFA import lives under Advanced; here you choose what to listen to */}
          <div className="ms-segment-small" role="radiogroup" aria-label="Test sound">
            <button type="button" role="radio" aria-checked={sound === 'music'} className={sound === 'music' ? 'on' : ''} onClick={() => setSound('music')}>Music</button>
            <button type="button" role="radio" aria-checked={sound === 'noise'} className={sound === 'noise' ? 'on' : ''} onClick={() => setSound('noise')}>Pink noise</button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
