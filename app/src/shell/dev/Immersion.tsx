// §128 R1.3 step 0: Off / real 5.1 / 360 / Depth on the same clip, level-matched and in sync, for the owner's ears.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Biquad } from '../../eq/biquad'
import { loadEarCorrection } from '../../spatial/earCorrection'
import { loadHrirSet } from '../../spatial/hrir'
import { blendSets } from '../../spatial/blend'
import { resampleSet, ringIndex, SpatialStage, UP_AZ } from '../../spatial/stage'
import { SURROUND_AZ, depthDirect, downmix51, rms, splitStereo } from '../../spatial/depth'
import { FRAME, PAN_SOURCES } from '../../spatial/upmixCore'
import type { HrirSet } from '../../spatial/types'

type Version = 'off' | 'surround' | '360' | 'depth' | 'fronts' | 'rears' | 'speakers' | 'virtual51' | 'app' | 'appFullBass' | Tuned
/** §134: Narrow through the real player with the new heads, 3D blend and Room. */
type Tuned = 'nFabian' | 'nKu100' | 'b50' | 'b100' | 'r50' | 'r100'
const TUNED: Record<Tuned, { base: string; blend: number; room: number }> = {
  nFabian: { base: 'generic', blend: 0, room: 0 },
  nKu100: { base: 'sadie-ku100', blend: 0, room: 0 },
  b50: { base: 'generic', blend: 0.5, room: 0 },
  b100: { base: 'generic', blend: 1, room: 0 },
  r50: { base: 'generic', blend: 0, room: 0.5 },
  r100: { base: 'generic', blend: 0, room: 1 },
}
const VERSIONS: Version[] = ['off', 'surround', '360', 'depth', 'fronts', 'rears', 'speakers', 'virtual51', 'app', 'appFullBass', 'nFabian', 'nKu100', 'b50', 'b100', 'r50', 'r100']
const LABEL: Record<Version, string> = { off: '1 · Off', surround: '2 · Real 5.1', '360': '3 · 360', depth: '4 · Depth', fronts: '5 · 5.1 without surrounds', rears: '6 · Surrounds only', speakers: '7 · Stereo on 2 speakers', virtual51: '8 · Stereo as 5.1', app: '9 · Deep (the app)', appFullBass: '10 · Deep, no bass bypass', nFabian: '11 · Narrow, FABIAN', nKu100: '12 · Narrow, KU100', b50: '13 · 3D 50%', b100: '14 · 3D 100%', r50: '15 · Room 50%', r100: '16 · Room 100%' }
const HINT: Record<Version, string> = { off: 'Plain stereo', surround: 'The surround mix on 6 virtual speakers', '360': "Today's 360, from stereo", depth: 'New: only the room moves around you', fronts: 'Front left, centre, front right', rears: 'Only the two speakers behind you', speakers: 'The stereo on two virtual speakers in front (Speakers mode)', virtual51: 'Main sound on 2 front speakers, the room on 2 behind you', app: 'Version 8 through the real player, at its own level (50%, 110°, 200 Hz); bass below 50 Hz plain (§133)', appFullBass: 'Version 9 before §133: all the bass through Immersion', nFabian: '§134: Narrow through the app, the clean FABIAN head (today\'s default)', nKu100: '§134: the same with the KU100 dummy head (Clean studio)', b50: 'FABIAN with the pp14 ears blended in halfway (Clean ↔ 3D)', b100: 'The pp14 ears alone (what pp14 sounded like before)', r50: 'FABIAN with half the room (Room slider)', r100: 'FABIAN with all the room (the old Living Room)' }
const CLIP_S = 60
const FADE_S = 0.03

type Stereo = [Float32Array, Float32Array]
const f32 = (a: Float32Array) => a as Float32Array<ArrayBuffer>

/** The app's ear correction in front of every virtual speaker (as Speakers mode has it); null = off. */
let ear: Biquad[] | null = null

/** Linkwitz-Riley 4th order (two Butterworths): its low and high halves add back up flat. */
const lr4 = (kind: 'lowpass' | 'highpass', fc: number): Biquad[] => [0, 1].map(() => ({ kind, fc, gain: 0, q: Math.SQRT1_2 }))

/** Each mono source (through its own filters, then the ear correction) through the HRIR at its angle (+ = left), plus an optional dry stereo part. */
async function place(set: HrirSet, sr: number, n: number, sources: { sig: Float32Array; az: number; filters?: Biquad[] }[], dry?: Stereo): Promise<Stereo> {
  const ctx = new OfflineAudioContext(2, n, sr)
  for (const { sig, az, filters } of sources) {
    const b = ctx.createBuffer(1, n, sr)
    b.copyToChannel(f32(sig), 0)
    const src = new AudioBufferSourceNode(ctx, { buffer: b })
    const cv = new ConvolverNode(ctx, { disableNormalization: true, channelCount: 1, channelCountMode: 'explicit' })
    const p = set.ring[ringIndex(az, set.stepDeg, set.ring.length)]
    const ir = ctx.createBuffer(2, Math.max(p.left.length, p.right.length), sr)
    ir.copyToChannel(f32(p.left), 0)
    ir.copyToChannel(f32(p.right), 1)
    cv.buffer = ir
    let last: AudioNode = src
    for (const f of [...(filters ?? []), ...(ear ?? [])]) {
      last = last.connect(new BiquadFilterNode(ctx, { type: f.kind === 'peak' ? 'peaking' : f.kind, frequency: f.fc, Q: f.q, gain: f.gain }))
    }
    last.connect(cv).connect(ctx.destination)
    src.start()
  }
  if (dry) {
    const b = ctx.createBuffer(2, n, sr)
    b.copyToChannel(f32(dry[0]), 0)
    b.copyToChannel(f32(dry[1]), 1)
    const src = new AudioBufferSourceNode(ctx, { buffer: b })
    src.connect(ctx.destination)
    src.start()
  }
  const out = await ctx.startRendering()
  return [out.getChannelData(0), out.getChannelData(1)]
}

let ctx: AudioContext | null = null
const audio = () => (ctx ??= new AudioContext({ latencyHint: 'playback' }))

interface Clip { stereo: Stereo; surround: Float32Array[] | null; split: Float32Array[]; set: HrirSet; sr: number; n: number; name: string }

export function Immersion() {
  const [status, setStatus] = useState('A 5.1 file gets all four; a stereo song gets Off, 360 and Depth.')
  const [startS, setStartS] = useState(60)
  const [amount, setAmount] = useState(50)
  const [crossHz, setCrossHz] = useState(200)
  const [earOn, setEarOn] = useState(true)
  const [spread, setSpread] = useState(110)
  const [active, setActive] = useState<Version>('off')
  const [ready, setReady] = useState<Version[]>([])
  const [playing, setPlaying] = useState(false)
  const file = useRef<File | null>(null)
  const clip = useRef<Clip | null>(null)
  const buffers = useRef(new Map<Version, AudioBuffer>())
  // for checks by script, like listenTrace
  Object.assign(window, { immersionBuffers: buffers.current })
  const live = useRef<{ srcs: AudioBufferSourceNode[]; gains: Map<Version, GainNode>; t0: number } | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active

  const toBuffer = (s: Stereo, level: number) => {
    const c = clip.current as Clip
    const b = audio().createBuffer(2, c.n, c.sr)
    for (let k = 0; k < 2; k++) b.copyToChannel(f32(s[k].map((v) => v * level)), k)
    return b
  }

  const stop = () => {
    live.current?.srcs.forEach((s) => { try { s.stop() } catch { /* already stopped */ } })
    live.current = null
    setPlaying(false)
  }

  /** All versions start together (looping) so switching only moves gains; `at` = seconds into the clip. */
  const play = (at = 0) => {
    stop()
    const a = audio()
    void a.resume()
    const t = a.currentTime + 0.1
    const srcs: AudioBufferSourceNode[] = []
    const gains = new Map<Version, GainNode>()
    for (const [v, buffer] of buffers.current) {
      const g = new GainNode(a, { gain: v === activeRef.current ? 1 : 0 })
      const s = new AudioBufferSourceNode(a, { buffer, loop: true })
      s.connect(g).connect(a.destination)
      s.start(t, at % buffer.duration)
      srcs.push(s)
      gains.set(v, g)
    }
    live.current = { srcs, gains, t0: t - at }
    setPlaying(true)
  }

  const pick = (v: Version) => {
    if (!buffers.current.has(v)) return
    setActive(v)
    const l = live.current
    if (!l) return
    const t = audio().currentTime
    for (const [k, g] of l.gains) {
      g.gain.cancelScheduledValues(t)
      g.gain.setValueAtTime(g.gain.value, t)
      g.gain.linearRampToValueAtTime(k === v ? 1 : 0, t + FADE_S)
    }
  }

  const renderDepth = async () => {
    const c = clip.current
    if (!c) return
    const k = amount / 100
    const [ambL, ambR] = [c.split[PAN_SOURCES], c.split[PAN_SOURCES + 1]]
    const s = await place(c.set, c.sr, c.n, k ? [{ sig: ambL.map((v) => v * k), az: spread }, { sig: ambR.map((v) => v * k), az: -spread }] : [], depthDirect(c.stereo[0], c.stereo[1], ambL, ambR, k))
    buffers.current.set('depth', toBuffer(s, rms(c.stereo) / (rms(s) || 1)))
    // §128: 7 and Depth together, laid out like 5.1: what's left after the ambience on ±30°, the ambience behind
    const [dL, dR] = depthDirect(c.stereo[0], c.stereo[1], ambL, ambR, k)
    // the room's bass stays with the front speakers (below crossHz), so it doesn't boom from behind
    const room = (sig: Float32Array, side: 1 | -1) => {
      const s = sig.map((x) => x * k)
      return crossHz ? [{ sig: s, az: 30 * side, filters: lr4('lowpass', crossHz) }, { sig: s, az: spread * side, filters: lr4('highpass', crossHz) }] : [{ sig: s, az: spread * side }]
    }
    const v = await place(c.set, c.sr, c.n, [{ sig: dL, az: 30 }, { sig: dR, az: -30 }, ...(k ? [...room(ambL, 1), ...room(ambR, -1)] : [])])
    buffers.current.set('virtual51', toBuffer(v, rms(c.stereo) / (rms(v) || 1)))
  }

  // §128 R1.5: the app's Deep mode itself, offline, so it can be checked against version 8
  const renderApp = async (v: 'app' | 'appFullBass' | Tuned = 'app') => {
    const c = clip.current
    if (!c) return
    const oc = new OfflineAudioContext(2, c.n + FRAME, c.sr)
    const stage = new SpatialStage(oc)
    const t = v === 'app' || v === 'appFullBass' ? null : TUNED[v]
    if (t) {
      const base = await loadHrirSet(t.base)
      stage.setHrir(t.blend ? blendSets(base, await loadHrirSet('hutubs-14'), t.blend) : base)
      stage.setRoom(t.room)
    } else stage.setHrir(c.set)
    if (ear) stage.setEarCorrection(ear)
    stage.setMode(t ? 'speakers' : 'deep')
    if (v === 'appFullBass') stage.setBassBypass(0)
    const src = oc.createBufferSource()
    src.buffer = toBuffer(c.stereo, 1)
    src.connect(stage.input)
    stage.output.connect(oc.destination)
    src.start()
    // the split worklet and the speakers' impulse responses load on timers
    await new Promise((r) => setTimeout(r, 1500))
    const out = await oc.startRendering()
    // every path waits FRAME samples (the split's latency)
    buffers.current.set(v, toBuffer([out.getChannelData(0).slice(FRAME), out.getChannelData(1).slice(FRAME)], 1))
  }

  const load = async () => {
    const f = file.current
    if (!f) return
    stop()
    buffers.current.clear()
    setReady([])
    setStatus(`Decoding ${f.name}…`)
    const a = audio()
    const whole = await a.decodeAudioData(await f.arrayBuffer())
    const sr = a.sampleRate
    const from = Math.min(Math.floor(startS * sr), Math.max(0, whole.length - sr))
    const n = Math.min(CLIP_S * sr, whole.length - from)
    const chans = Array.from({ length: whole.numberOfChannels }, (_, i) => whole.getChannelData(i).slice(from, from + n))
    const surround = chans.length === 6 ? chans : null
    const stereo: Stereo = surround ? downmix51(surround) : [chans[0], chans[1] ?? chans[0]]
    setStatus('Splitting for 360 / Depth…')
    await new Promise((r) => setTimeout(r, 0))
    const split = splitStereo(stereo[0], stereo[1])
    const set = resampleSet(await loadHrirSet('generic'), sr)
    ear = earOn ? await loadEarCorrection() : null
    clip.current = { stereo, surround, split, set, sr, n, name: f.name }
    const level = rms(stereo)
    buffers.current.set('off', toBuffer(stereo, 1))
    if (surround) {
      setStatus('Rendering real 5.1…')
      const s = await place(set, sr, n, SURROUND_AZ.flatMap((az, i) => (az === null ? [] : [{ sig: surround[i], az }])))
      const g = level / (rms(s) || 1)
      buffers.current.set('surround', toBuffer(s, g))
      // the same gain as Real 5.1, so taking a part away is heard as missing, not made up for
      const part = async (keep: number[]) => toBuffer(await place(set, sr, n, keep.map((i) => ({ sig: surround[i], az: SURROUND_AZ[i] as number }))), g)
      buffers.current.set('fronts', await part([0, 1, 2]))
      buffers.current.set('rears', await part([4, 5]))
    }
    const two = await place(set, sr, n, [{ sig: stereo[0], az: 30 }, { sig: stereo[1], az: -30 }])
    buffers.current.set('speakers', toBuffer(two, level / (rms(two) || 1)))
    setStatus('Rendering 360…')
    const s360 = await place(set, sr, n, split.map((sig, i) => ({ sig, az: UP_AZ[i] })))
    buffers.current.set('360', toBuffer(s360, level / (rms(s360) || 1)))
    setStatus('Rendering Depth…')
    await renderDepth()
    setStatus('Rendering Deep through the app…')
    await renderApp()
    await renderApp('appFullBass')
    setStatus('Rendering the §134 heads, 3D and Room…')
    for (const v of Object.keys(TUNED) as Tuned[]) await renderApp(v)
    setReady([...buffers.current.keys()])
    setStatus(`Ready: ${n / sr | 0} s from ${(from / sr) | 0} s, ${whole.numberOfChannels === 6 ? '5.1 surround' : 'stereo'}.`)
  }

  // Depth's sliders: re-render, then carry on from the same moment
  useEffect(() => {
    if (!clip.current) return
    const id = setTimeout(() => {
      const l = live.current
      const at = l ? audio().currentTime - l.t0 : null
      void renderDepth().then(() => { if (at !== null) play(at) })
    }, 300)
    return () => clearTimeout(id)
  }, [amount, spread, crossHz]) // eslint-disable-line react-hooks/exhaustive-deps

  // a new start point cuts a new clip
  useEffect(() => {
    if (!clip.current) return
    const id = setTimeout(() => void load(), 500)
    return () => clearTimeout(id)
  }, [startS, earOn]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = VERSIONS[Number(e.key) - 1]
      if (v && (e.target as HTMLElement).tagName !== 'INPUT') pick(v)
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); stop() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const btn = (on: boolean): CSSProperties => ({
    padding: '18px 12px', borderRadius: 14, border: on ? '2px solid #7aa2ff' : '1px solid #555', fontSize: 16,
    background: on ? '#24324f' : '#222', color: '#eee', cursor: 'pointer', textAlign: 'left',
  })

  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 560, margin: '40px auto', padding: '0 16px', lineHeight: 1.5, color: '#eee' }}>
      <style>{'body { background: #121212; margin: 0 } button:disabled { opacity: .35; cursor: default }'}</style>
      <h1 style={{ marginBottom: 4 }}>Immersion test</h1>
      <label style={{ ...btn(false), display: 'block', textAlign: 'center' }}>
        {clip.current ? `Song: ${clip.current.name} (tap to change)` : 'Choose a song'}
        <input type="file" accept="audio/*,.flac" data-test="immersion-file" style={{ display: 'none' }}
          onChange={(e) => { file.current = e.target.files?.[0] ?? null; void load() }} />
      </label>
      <p data-test="immersion-status" style={{ opacity: 0.7, minHeight: 24 }}>{status}</p>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {VERSIONS.map((v) => (
          <button key={v} type="button" data-test={`immersion-${v}`} disabled={!ready.includes(v)} onClick={() => pick(v)} style={btn(v === active)}>
            <b>{LABEL[v]}</b><br /><small style={{ opacity: 0.7 }}>{HINT[v]}</small>
          </button>
        ))}
      </div>
      <button type="button" disabled={!ready.length} onClick={() => (playing ? stop() : play())}
        style={{ ...btn(playing), width: '100%', marginTop: 10, textAlign: 'center', fontSize: 18 }}>{playing ? 'Stop' : 'Play'}</button>
      <details style={{ marginTop: 16 }}>
        <summary style={{ cursor: 'pointer' }}>Options</summary>
        <label style={{ display: 'block', marginTop: 8 }}>Clip starts at {startS} s
          <input type="range" min={0} max={360} step={10} value={startS} onChange={(e) => setStartS(Number(e.target.value))} style={{ width: '100%' }} /></label>
        <label style={{ display: 'block' }}>Depth: ambience moved {amount}%
          <input type="range" min={0} max={150} step={10} value={amount} onChange={(e) => setAmount(Number(e.target.value))} style={{ width: '100%' }} /></label>
        <label style={{ display: 'block' }}>Depth: ambience at ±{spread}° (90 sides · 135 behind the shoulders · 150 behind)
          <input type="range" min={60} max={150} step={5} value={spread} onChange={(e) => setSpread(Number(e.target.value))} style={{ width: '100%' }} /></label>
        <label style={{ display: 'block' }}>8 · the room's bass stays in front below {crossHz ? `${crossHz} Hz` : '(off)'}
          <input type="range" min={0} max={500} step={50} value={crossHz} onChange={(e) => setCrossHz(Number(e.target.value))} style={{ width: '100%' }} /></label>
        <label style={{ display: 'block' }}><input type="checkbox" checked={earOn} onChange={(e) => setEarOn(e.target.checked)} /> Ear correction on the virtual speakers (as the app's Speakers mode)</label>
        <p style={{ opacity: 0.7 }}>Keys 1–8 switch. The Depth sliders also move 8's room. All play at the same loudness, except 5 and 6: parts of 2 at its level. Generic HRTF, no head tracking; Depth at 0% is the song untouched.</p>
      </details>
    </main>
  )
}
