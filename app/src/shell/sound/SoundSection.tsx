// Settings → Equalizer → Sound (§68) & Spatial / Crossfeed (§73.A1):
// What you listen on, what to make it sound like (target or another device), plus
// Crossfeed (CanOpener-style) and Virtual Speakers & HRTF (room/speaker stage, SOFA HRTF profiles,
// Head Size ITD scaling, Ear Canal Resonance compensation, and Head Tracking).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dialog, Icon, Menu, PickSheet, useLongPress } from '../ui'
import { Slider } from '../PlayerBar'
import { useDatabase } from '../database/DatabasePage'
import { listModels, type Database } from '../database/catalog'
import { imgUrl } from '../../reviews/reviews'
import { airMode } from '../../audio/filter'
import { loadFit } from '../../fit/fit'
import { kindOfIem, type CatalogKind } from '../../data/catalog'
import { DEFAULT_TARGET } from '../../gallery/gallery'
import { useRefs } from '../tournament/engine'
import { appPlayer, engineSampleRate, hrtfTestClip } from '../engine'
import { kindDetail } from '../tournament/kinds'
import { familyOf, linearLatencyMs, soundCurve, targetsFor, type SoundResult } from './soundCurve'
import { setSound, useSound } from './soundState'
import { setActive } from './gear'
import { useShell } from '../context'
import {
  addProfile,
  DEFAULT_SPATIAL,
  deleteProfile,
  loadSpatial,
  onSpatialChange,
  renameProfile,
  switchProfile,
  updateSpatial,
  XF_AMOUNT_RANGE,
  XF_ANGLE_RANGE,
} from '../../spatial/settings'
import { crossfeedParams } from '../../spatial/stage'
import { Spatial360View } from './Spatial360View'
import { forgetHrirSet, loadHrirIndex, type HrirIndexEntry } from '../../spatial/hrir'
import { deleteStoredHrir, IMPORTED_ID, loadStoredHrir, saveStoredHrir } from '../../spatial/hrirStore'
import { importSofa } from '../../spatial/sofa'
import { HrtfPicker } from '../../spatial/hrtfPicker'
import { isBaseId } from '../../spatial/blend'
import { applyPreset, presetOf, SOUND_PRESETS, TuneSliders } from './TuneSliders'
import { earbudsTracker, recenterHeadTracking, useHeadTracking } from '../../headtrack/driver'
import { EarbudsCalibration } from './EarbudsCalibration'
import type { SpatialMode, SpatialSettings } from '../../spatial/types'

const KINDS = new Set(['iems', 'tws', 'headphones'] as const)
// what you listen on can also be speakers or a soundbar (§78 B); they sound like each other only (§80 E)
const LISTEN_KINDS = new Set(['iems', 'tws', 'headphones', 'speakers', 'soundbar'] as const)
const ROOM_KINDS = new Set(['speakers', 'soundbar'] as const)

const SPATIAL_MODE_OPTS: readonly { mode: SpatialMode; label: string; hint: string }[] = [
  { mode: 'off', label: 'Off', hint: 'Standard headphone stereo' },
  { mode: 'crossfeed', label: 'Crossfeed', hint: 'CanOpener natural stereo blend' },
  { mode: 'speakers', label: 'Narrow', hint: 'Two virtual speakers in front: the sound sits around the back of your head' },
  { mode: 'deep', label: 'Deep', hint: "The speakers with the mix's room moved behind you: the sound comes forward, toward your chest" },
]

const XF_PRESETS: readonly { label: string; amount: number; angle: number; cutHz: number }[] = [
  { label: 'Default', amount: 100, angle: 30, cutHz: 700 },
  { label: 'Mix engineer', amount: 80, angle: 30, cutHz: 650 },
  { label: 'Lifelike', amount: 125, angle: 45, cutHz: 750 },
  { label: 'Old stereo', amount: 140, angle: 60, cutHz: 900 },
]

const STAGE_PRESETS: readonly { id: string; label: string; mode: SpatialSettings['immersionStyle']; note: string }[] = [
  { id: 'nearfield', label: 'Narrow', mode: 'speakers', note: 'Two speakers in front; the sound sits around the back of your head' },
  { id: 'deep', label: 'Deep', mode: 'deep', note: "The mix's room moved behind you; the sound comes forward to your chest" },
]


function DevicePicker({ db, label, onPick, kinds = KINDS }: { db: Database; label: string; onPick: (id: string) => void; kinds?: ReadonlySet<CatalogKind> }) {
  const [query, setQuery] = useState('')
  const matches = useMemo(() => (query ? listModels(db.models, { query, kinds: new Set(kinds), reviewedOnly: false, sort: 'name' }).slice(0, 8) : []), [db, query, kinds])
  return (
    <>
      <label className="ms-search">
        <Icon name="search" />
        <input placeholder={!kinds.has('iems') ? 'Search speakers or soundbars' : kinds.has('speakers') ? 'Search IEMs, headphones or speakers' : 'Search IEMs, TWS or headphones'} aria-label={label} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {matches.length > 0 && (
        <div className="ms-tz-list">
          {matches.map((m) => {
            const img = m.photoId ? db.catalog.images[m.photoId] : null
            return (
              <button type="button" key={m.id} className="ms-tz-row" onClick={() => { onPick(m.id); setQuery('') }}>
                <span className="ms-tz-photo">{img ? <img src={imgUrl(img.src)} alt="" /> : <Icon name="headphones" />}</span>
                <span className="grow">{m.name}</span>
                <small>{kindDetail(m.kind, m.members[0].back)}</small>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}

/** Device, aim and result on one small graph (dB, levelled at 300 Hz–3 kHz). */
function SoundGraph({ grid, r }: { grid: ArrayLike<number>; r: SoundResult }) {
  const x = (hz: number) => (Math.log(hz / 20) / Math.log(1000)) * 1000
  const lines = useMemo(() => {
    const mid = Array.from(grid).flatMap((f, i) => (f >= 300 && f <= 3000 ? [i] : []))
    const level = (c: ArrayLike<number>) => mid.reduce((s, i) => s + c[i], 0) / mid.length
    const path = (c: ArrayLike<number>) => {
      const l = level(c)
      return Array.from(grid).map((f, i) => `${x(f).toFixed(1)},${(60 - (c[i] - l) * 3).toFixed(1)}`).join(' ')
    }
    const heard = r.curve ? r.reference.map((v, i) => v + r.curve![i]) : r.reference
    return { device: path(r.reference), aim: r.aim ? path(r.aim) : null, heard: path(heard) }
  }, [grid, r])
  return (
    <div className="ms-snd-graph">
      <svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true">
        {[100, 1000, 10000].map((hz) => <line key={hz} x1={x(hz)} x2={x(hz)} y1="0" y2="120" />)}
        <line x1="0" x2="1000" y1="60" y2="60" />
        <polyline className="device" points={lines.device} />
        {lines.aim && <polyline className="aim" points={lines.aim} />}
        <polyline className="heard" points={lines.heard} />
      </svg>
      <div className="ms-snd-legend"><span className="device">Your device</span>{lines.aim && <span className="aim">Aim</span>}<span className="heard">What you'll hear</span></div>
    </div>
  )
}

/**
 * §73.A1 — Dedicated Spatial & Crossfeed section with CanOpener-style Crossfeed,
 * Virtual Speaker Stage & Room reflections, SOFA HRTF selector + custom .sofa upload,
 * Head Size (cm / ITD scale), Ear Canal Resonance compensation, and Camera Head Tracking.
 */
/** §107 G / §129: AutoEQ's "Pick HRTF" asks for the test pop-up when the Spatial page shows. */
let hrtfTestWanted = false
export const openHrtfTestOnArrival = () => { hrtfTestWanted = true }

/**
 * §115 F: one half or the other. 'crossfeed' (Equalizer → Spatial): crossfeed only. 'stage' (Wireless control):
 * virtual speakers, room, 360, HRTF and head tracking. They are one setting (`mode`), so each half says when the other
 * is the one playing.
 */
export function SpatialCrossfeedSection({ part = 'all', onOther }: { part?: 'all' | 'spatial' | 'immersion' | 'tracking'; onOther?: () => void } = {}) {
  const [spatial, setSpatialState] = useState<SpatialSettings>(() => loadSpatial())
  const [hrirList, setHrirList] = useState<HrirIndexEntry[]>([])
  const [importedName, setImportedName] = useState<string | null>(null)
  const [sofaBusy, setSofaBusy] = useState(false)
  const [sofaError, setSofaError] = useState<string | null>(null)
  // §129: HRTF is one closed row under Immersion until opened; profiles are the people who listen here
  const [hrtfOpen, setHrtfOpen] = useState(false)
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null)
  const [profileMenu, setProfileMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const press = useLongPress()
  const sofaInputRef = useRef<HTMLInputElement | null>(null)
  const trackState = useHeadTracking()
  const [calibrating, setCalibrating] = useState(false)
  const closeCalibration = useCallback(() => setCalibrating(false), [])
  // §104 C: earbuds that were never calibrated get the calibration as soon as their tracking starts
  useEffect(() => {
    if (trackState.status === 'on' && spatial.headTracking === 'earbuds' && earbudsTracker()?.calibrated === false) setCalibrating(true)
  }, [trackState.status, spatial.headTracking])

  useEffect(() => onSpatialChange(setSpatialState), [])

  useEffect(() => {
    let alive = true
    loadHrirIndex()
      .then((list) => {
        if (alive) setHrirList(list)
      })
      .catch(() => {})
    loadStoredHrir(IMPORTED_ID)
      .then((s) => {
        if (alive) setImportedName(s?.name ?? null)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const crossfeedOn = spatial.mode === 'crossfeed'
  const showImmersion = part === 'all' || part === 'immersion'
  const showCrossfeed = part === 'all' || part === 'spatial'
  const speakersOn = spatial.mode === 'speakers' || spatial.mode === 'room' || spatial.mode === 'deep' || spatial.mode === '360'
  // §128: turning Immersion on before an HRTF was ever chosen opens the by-ear test as a pop-up
  const immersive = spatial.mode === 'speakers' || spatial.mode === 'room' || spatial.mode === 'deep'
  const wasImmersive = useRef(immersive)
  // the mode to go back to when the pop-up is closed without a choice: Immersion stays off until an HRTF is chosen
  const beforeImmersion = useRef<SpatialMode>(immersive ? 'off' : spatial.mode)
  const [askHrtf, setAskHrtf] = useState(() => {
    const wanted = hrtfTestWanted
    hrtfTestWanted = false
    return wanted
  })
  // a listener switched to (or just added) who has no HRTF yet gets the test too
  const lastProfile = useRef(spatial.activeProfile)
  useEffect(() => {
    const newListener = lastProfile.current !== spatial.activeProfile
    if (immersive && (!wasImmersive.current || newListener) && !spatial.hrtfPicked && showImmersion) setAskHrtf(true)
    if (!immersive) beforeImmersion.current = spatial.mode
    wasImmersive.current = immersive
    lastProfile.current = spatial.activeProfile
  }, [immersive, spatial.hrtfPicked, spatial.mode, spatial.activeProfile, showImmersion])
  const listener = spatial.profiles.find((p) => p.id === spatial.activeProfile)
  const nameOf = (id: string) => hrirList.find((e) => e.id === id)?.name.replace('HUTUBS ', '') ?? id
  const hrtfName = spatial.hrirId === IMPORTED_ID ? importedName ?? 'Your .sofa' : `${nameOf(spatial.baseId)}${spatial.blendPct > 0 ? ` + ${nameOf(spatial.hrirId)} ${spatial.blendPct}%` : ''}`
  // §119: 360 is tuned as a whole; while it plays, the Spatial tab's modes and crossfeed wait (HRTF and head stay open)
  const locked = (part === 'spatial' || part === 'immersion') && spatial.mode === '360'
  const lockStyle = locked ? { opacity: 0.45, pointerEvents: 'none' as const } : undefined
  const xfAmount = spatial.xfAmount ?? DEFAULT_SPATIAL.xfAmount
  const xfAngle = spatial.xfAngle ?? DEFAULT_SPATIAL.xfAngle
  const xfCutHz = spatial.xfCutHz ?? DEFAULT_SPATIAL.xfCutHz
  const earResonancePct = spatial.earPct ?? DEFAULT_SPATIAL.earPct
  const xfParams = crossfeedParams(xfAmount, xfAngle, xfCutHz)
  const delayUs = xfParams ? Math.round((xfParams.delayS + 1 / (2 * Math.PI * xfCutHz)) * 1e6) : 0

  const handleSofaUpload = async (file: File) => {
    setSofaBusy(true)
    setSofaError(null)
    try {
      const set = await importSofa(file)
      await saveStoredHrir(set)
      forgetHrirSet(IMPORTED_ID)
      setImportedName(set.name)
      updateSpatial({ hrirId: IMPORTED_ID, hrtfPicked: true, mode: spatial.mode === 'off' ? spatial.immersionStyle : spatial.mode })
    } catch (e) {
      setSofaError(e instanceof Error ? e.message : String(e))
    } finally {
      setSofaBusy(false)
    }
  }

  const handleRemoveSofa = async () => {
    await deleteStoredHrir(IMPORTED_ID).catch(() => {})
    forgetHrirSet(IMPORTED_ID)
    setImportedName(null)
    if (spatial.hrirId === IMPORTED_ID) {
      updateSpatial({ hrirId: DEFAULT_SPATIAL.hrirId })
    }
  }

  return (
    <section className={`ms-snd spatial${spatial.mode !== 'off' ? ' on' : ''}`}>
      <div className="ms-snd-head">
        <Icon name="surround_sound" />
        <div className="grow">
          <h3>{part === 'tracking' ? '360 audio' : part === 'immersion' ? 'Immersion' : <>Spatial &amp; Crossfeed</>}</h3>
          <p>{part === 'tracking' ? 'Sound all around you that stays put when you turn your head.' : part === 'immersion' ? 'Your music on virtual speakers through your HRTF, instead of inside your head.' : 'Out-of-head stereo crossfeed.'}</p>
        </div>
      </div>
      {/* the two halves are one setting: say when the other one is playing (owner, §115 F) */}
      {locked && (
        <p className="ms-tz-note warn">360 audio is on (Connected control), so these wait until it's off.{' '}
          <button type="button" className="ms-btn text" onClick={() => updateSpatial({ mode: 'off', modeBeforeTracking: null })}>Turn off 360</button>
          {onOther && <button type="button" className="ms-btn text" onClick={onOther}>Open 360</button>}</p>
      )}
      {part === 'spatial' && immersive && (
        <p className="ms-tz-note warn">Immersion is on (Connected control). Turning crossfeed on replaces it.</p>
      )}
      {part === 'tracking' && spatial.mode !== '360' && spatial.mode !== 'off' && (
        <p className="ms-tz-note warn">{crossfeedOn ? 'Crossfeed (Equalizer → Spatial)' : 'Immersion'} is on. Turning 360 on replaces it.{onOther && <> <button type="button" className="ms-btn text" onClick={onOther}>Open</button></>}</p>
      )}
      {part === 'tracking' && (
        <div className="ms-snd-row">
          <div className="ms-snd-switchline">
            <div><b>360 audio</b><p className="ms-tz-note tight">Your HRTF and head size come from Immersion.</p></div>
            <input type="checkbox" role="switch" aria-label="360 audio" className="ms-switch" checked={spatial.mode === '360'}
              onChange={(e) => updateSpatial({ mode: e.target.checked ? '360' : 'off', modeBeforeTracking: null })} />
          </div>
          <Spatial360View on={spatial.mode === '360'} />
        </div>
      )}

      {/* Mode Selector */}
      {part === 'all' && <div className="ms-snd-row" style={lockStyle}>
        <small>Spatial stage mode</small>
        <div className="ms-tz-seg modes" role="radiogroup" aria-label="Spatial stage mode">
          {SPATIAL_MODE_OPTS.map((m) => (
            <button
              type="button"
              key={m.mode}
              role="radio"
              aria-checked={spatial.mode === m.mode}
              className={spatial.mode === m.mode ? 'on' : ''}
              // a mode picked by hand is the one to keep: head tracking going off no longer brings back the old one
              onClick={() => updateSpatial({ mode: m.mode, modeBeforeTracking: null, ...(m.mode === 'speakers' || m.mode === 'deep' ? { immersionStyle: m.mode } : {}) })}
              title={m.hint}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>}

      {/* 1. Crossfeed (CanOpener-style) */}
      {showCrossfeed && <div className="ms-snd-row ms-snd-part" style={lockStyle}>
        <div className="ms-snd-switchline">
          <div>
            <b>Crossfeed (CanOpener-style)</b>
            <p className="ms-tz-note tight">
              Blends a delayed, low-passed signal into the opposite ear so hard-panned stereo sounds natural on headphones.
            </p>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="Enable Crossfeed"
            className="ms-switch"
            checked={crossfeedOn}
            onChange={(e) => updateSpatial({ mode: e.target.checked ? 'crossfeed' : 'off' })}
          />
        </div>

        <div className="ms-tz-seg" role="group" aria-label="Crossfeed presets">
          {XF_PRESETS.map((p) => {
            const active = crossfeedOn && xfAmount === p.amount && xfAngle === p.angle && xfCutHz === p.cutHz
            return (
              <button
                type="button"
                key={p.label}
                className={active ? 'on' : ''}
                onClick={() => {
                  updateSpatial({ mode: 'crossfeed', xfAmount: p.amount, xfAngle: p.angle, xfCutHz: p.cutHz })
                }}
              >
                {p.label}
              </button>
            )
          })}
        </div>

        <div className="ms-snd-grid">
          <div className="ms-snd-row">
            <small>
              Crossfeed strength / feed level{' '}
              <b>{xfAmount}%{xfParams ? ` (−${xfParams.feedDb.toFixed(1)} dB feed)` : ' (Off)'}</b>
            </small>
            <Slider thick
              min={XF_AMOUNT_RANGE[0]}
              max={XF_AMOUNT_RANGE[1]}
              step={5}
              value={xfAmount}
              label="Crossfeed strength"
              onChange={(v) => updateSpatial({ mode: 'crossfeed', xfAmount: v })}
            />
          </div>
          <div className="ms-snd-row">
            <small>
              Speaker angle &amp; ITD delay <b>±{xfAngle}° ({delayUs} µs ITD)</b>
            </small>
            <Slider thick
              min={XF_ANGLE_RANGE[0]}
              max={XF_ANGLE_RANGE[1]}
              step={5}
              value={xfAngle}
              label="Crossfeed speaker angle"
              onChange={(v) => updateSpatial({ mode: 'crossfeed', xfAngle: v })}
            />
          </div>
        </div>

        <div className="ms-snd-row">
          <small>
            Low-pass cutoff frequency <b>{xfCutHz} Hz</b> (head-shadow shelf transition)
          </small>
          <Slider thick
            min={400}
            max={1400}
            step={25}
            value={xfCutHz}
            label="Crossfeed cutoff frequency"
            onChange={(v) => {
              updateSpatial(crossfeedOn ? { xfCutHz: v } : { xfCutHz: v, mode: 'crossfeed' })
            }}
          />
        </div>
      </div>}

      {/* 2. Virtual Speakers & HRTF */}
      {showImmersion && <div className="ms-snd-row ms-snd-part">
        <div className="ms-snd-switchline" style={lockStyle}>
          <div>
            <b>Immersion</b>
            {part !== 'immersion' && <p className="ms-tz-note tight">
              Your music on virtual speakers through your HRTF, instead of inside your head.
            </p>}
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="Immersion"
            className="ms-switch"
            checked={speakersOn}
            onChange={(e) => updateSpatial({ mode: e.target.checked ? spatial.immersionStyle : 'off' })}
          />
        </div>

        {/* §128 R1.5: Immersion's choice, shown while it's on */}
        {speakersOn && spatial.mode !== '360' && <div className="ms-snd-row" style={lockStyle}>
          <small>Immersion style</small>
          <div className="ms-snd-targets" role="radiogroup" aria-label="Immersion style">
            {STAGE_PRESETS.map((p) => {
              const active = speakersOn && spatial.mode === p.mode
              return (
                <button
                  type="button"
                  key={p.id}
                  role="radio"
                  aria-checked={active}
                  className={`ms-snd-target${active ? ' on' : ''}`}
                  onClick={() => {
                    updateSpatial({ mode: p.mode, immersionStyle: p.mode })
                  }}
                >
                  <b>{p.label}</b>
                  <small>{p.note}</small>
                </button>
              )
            })}
          </div>
        </div>}

        {/* §134: the sound cards (the main control) and "Find your sound", then the three sliders */}
        {speakersOn && spatial.mode !== '360' && <div className="ms-snd-row" style={lockStyle}>
          <small>Sound</small>
          <div className="ms-snd-targets ms-sound-cards" role="radiogroup" aria-label="Sound">
            {SOUND_PRESETS.map((p) => {
              const on = presetOf(spatial)?.id === p.id
              return (
                <button type="button" key={p.id} role="radio" aria-checked={on} className={`ms-snd-target${on ? ' on' : ''}`} onClick={() => applyPreset(p, spatial)}>
                  <b>{p.label}</b>
                  <small>{p.note}</small>
                </button>
              )
            })}
            <button type="button" className="ms-snd-target find" onClick={() => setAskHrtf(true)}>
              <Icon name="hearing" size={26} />
              <b>Find your sound</b>
              <small>A 2½-minute test by ear</small>
            </button>
          </div>
        </div>}
        {speakersOn && <div className="ms-snd-row">
          <TuneSliders spatial={spatial} />
        </div>}

        {askHrtf && (
          <Dialog
            title="Find your sound"
            onClose={() => {
              setAskHrtf(false)
              if (!loadSpatial().hrtfPicked) updateSpatial({ mode: beforeImmersion.current, modeBeforeTracking: null })
            }}
            footer={<button type="button" className="ms-btn text" onClick={() => { updateSpatial({ hrtfPicked: true }); setAskHrtf(false) }}>Keep my sound</button>}
          >
            <HrtfPicker
              player={appPlayer()}
              library={[]}
              manifest={{ categories: {} as never, songs: [] }}
              loadClip={hrtfTestClip}
              onPick={() => setAskHrtf(false)}
            />
          </Dialog>
        )}

        {/* §129: HRTF belongs to Immersion: one closed row with who's listening, opened for the details */}
        {speakersOn && (
          <div className="ms-snd-row">
            <button type="button" className={`ms-hrtf-find${hrtfOpen ? ' open' : ''}`} aria-expanded={hrtfOpen} onClick={() => setHrtfOpen((v) => !v)}>
              <Icon name="hearing" size={30} />
              <span className="grow">
                <b>Advanced</b>
                <small>{listener?.name ?? 'You'} · {hrtfName}</small>
              </span>
              <Icon name={hrtfOpen ? 'expand_less' : 'expand_more'} size={24} />
            </button>
          </div>
        )}

        {speakersOn && hrtfOpen && <div className="ms-snd-row">
          <small>Who's listening</small>
          <div className="ms-chips" role="radiogroup" aria-label="Who's listening">
            {spatial.profiles.map((p) => (
              <button
                type="button"
                key={p.id}
                role="radio"
                aria-checked={p.id === spatial.activeProfile}
                className={`ms-chip big${p.id === spatial.activeProfile ? ' on' : ''}`}
                onClick={() => switchProfile(p.id)}
                {...press((x, y) => setProfileMenu({ id: p.id, x, y }))}
              >
                {p.name}
              </button>
            ))}
            <button type="button" className="ms-chip big" onClick={() => setNaming({ id: null, name: '' })}>
              <Icon name="person_add" size={18} /> Add
            </button>
          </div>
        </div>}

        {speakersOn && hrtfOpen && <div className="ms-snd-row">
          <small>Heads</small>
          <div className="ms-snd-hrtf">
            <PickSheet
              label="Heads"
              title="Heads"
              className="ms-snd-select"
              value={spatial.hrirId === IMPORTED_ID || spatial.blendPct >= 50 ? spatial.hrirId : spatial.baseId}
              onPick={(v) => {
                const mode = speakersOn ? spatial.mode : 'speakers'
                if (v === 'find') setAskHrtf(true)
                // §134: a clean head is the base; real ears are blended in (all the way if they weren't yet)
                else if (isBaseId(v)) updateSpatial({ baseId: v, blendPct: 0, hrirId: spatial.hrirId === IMPORTED_ID ? DEFAULT_SPATIAL.hrirId : spatial.hrirId, hrtfPicked: true, mode })
                else updateSpatial({ hrirId: v, blendPct: v === IMPORTED_ID ? spatial.blendPct : spatial.blendPct || 100, hrtfPicked: true, mode })
              }}
              groups={[
                { options: [{ value: 'find', label: 'Find your sound', note: 'A short blind test by ear', icon: 'hearing' }] },
                { title: 'Clean heads', options: hrirList.filter((e) => isBaseId(e.id)).map((e) => ({ value: e.id, label: e.name, note: e.source })) },
                { title: 'Real ears', options: hrirList.filter((e) => !isBaseId(e.id)).map((e) => ({ value: e.id, label: e.name, note: e.source })) },
                { title: 'Imported', options: importedName ? [{ value: IMPORTED_ID, label: importedName, note: 'Your .sofa file', icon: 'upload_file' }] : [] },
              ]}
            />

            <input
              ref={sofaInputRef}
              type="file"
              accept=".sofa"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void handleSofaUpload(f)
              }}
            />
            <button
              type="button"
              className="ms-btn tonal"
              disabled={sofaBusy}
              onClick={() => sofaInputRef.current?.click()}
            >
              <Icon name="upload_file" size={18} /> {sofaBusy ? 'Importing…' : 'Upload .sofa'}
            </button>
            {importedName && (
              <button type="button" className="ms-btn text" onClick={() => void handleRemoveSofa()}>
                Remove {importedName}
              </button>
            )}
          </div>
          {sofaError && <p className="ms-tz-note danger">{sofaError}</p>}
        </div>}

        {profileMenu && (
          <Menu
            x={profileMenu.x}
            y={profileMenu.y}
            onClose={() => setProfileMenu(null)}
            items={[
              { label: 'Rename', icon: 'edit', onSelect: () => setNaming({ id: profileMenu.id, name: spatial.profiles.find((p) => p.id === profileMenu.id)?.name ?? '' }) },
              ...(spatial.profiles.length > 1 ? [{ label: 'Delete', icon: 'delete', danger: true, onSelect: () => deleteProfile(profileMenu.id) }] : []),
            ]}
          />
        )}
        {naming && (
          <Dialog
            title={naming.id ? 'Rename listener' : 'Who is listening?'}
            onClose={() => setNaming(null)}
            footer={
              <>
                <button type="button" className="ms-btn text" onClick={() => setNaming(null)}>Cancel</button>
                <button
                  type="button"
                  className="ms-btn primary"
                  disabled={!naming.name.trim()}
                  onClick={() => {
                    if (naming.id) renameProfile(naming.id, naming.name)
                    else addProfile(naming.name)
                    setNaming(null)
                  }}
                >
                  {naming.id ? 'Save' : 'Add'}
                </button>
              </>
            }
          >
            <input className="ms-input filled" aria-label="Name" placeholder="Name" maxLength={24} autoFocus value={naming.name} onChange={(e) => setNaming({ ...naming, name: e.target.value })} />
          </Dialog>
        )}

        {/* Ear canal resonance compensation (the head width is the Width slider above, §134) */}
        {speakersOn && hrtfOpen && <div className="ms-snd-grid">
          <div className="ms-snd-row">
            <small>
              Ear canal resonance compensation <b>{earResonancePct}%</b>
            </small>
            <Slider thick
              min={0}
              max={150}
              step={5}
              value={earResonancePct}
              label="Ear canal resonance compensation"
              onChange={(v) => {
                updateSpatial({ earPct: v })
              }}
            />
            <p className="ms-tz-note">Removes double pinna/ear-canal gain (~3 kHz shout) when convolving Harman-tuned earphones with HRIRs.</p>
          </div>
        </div>}

      </div>}

      {/* Head Tracking (the earbuds' own sensors, §128): on the 360 screen (§119) */}
      {(part === 'all' || part === 'tracking') && <div className="ms-snd-row ms-snd-part">
        <div className="ms-snd-row">
          <div className="ms-snd-switchline">
            <div>
              <b>Head Tracking</b>
              <p className="ms-tz-note tight">
                Keeps the virtual speakers anchored in the room when you turn your head (±60° smooth convolver crossfade).
              </p>
            </div>
            <input
              type="checkbox"
              role="switch"
              aria-label="Enable Head Tracking"
              className="ms-switch"
              checked={spatial.headTracking !== 'off'}
              onChange={(e) =>
                updateSpatial(
                  e.target.checked
                    ? {
                        headTracking: 'earbuds',
                        // tracking needs speakers to turn: Crossfeed / Off move to Speakers, and come back when it's off
                        ...(speakersOn ? {} : { mode: spatial.immersionStyle, modeBeforeTracking: spatial.mode }),
                      }
                    : { headTracking: 'off', ...(spatial.modeBeforeTracking ? { mode: spatial.modeBeforeTracking, modeBeforeTracking: null } : {}) },
                )
              }
            />
          </div>
          {spatial.headTracking !== 'off' && (
            <div className="ms-snd-track">
              <span className="ms-set-badge">
                {trackState.status === 'starting'
                  ? 'Connecting to the earbuds…'
                  : trackState.status === 'on'
                    ? trackState.face
                      ? `Yaw ${trackState.yaw >= 0 ? `+${Math.round(trackState.yaw)}` : Math.round(trackState.yaw)}°`
                      : 'Earbuds not in the ears'
                    : 'Standby'}
              </span>
              {trackState.status === 'on' && (
                <button type="button" className="ms-btn tonal" onClick={recenterHeadTracking}>
                  Recentre straight ahead
                </button>
              )}
              {trackState.status === 'on' && (
                <button type="button" className="ms-btn text" onClick={() => setCalibrating(true)}>
                  Calibrate earbuds
                </button>
              )}
              {calibrating && <EarbudsCalibration onClose={closeCalibration} />}
              <label className="ms-snd-switchline">
                <div>
                  <b>Front follows me</b>
                  <p className="ms-tz-note tight">{spatial.mode === '360' ? 'After a big turn (like your chair), that way becomes the front. Looking at an instrument stays put.' : 'After you face a new way for a few seconds, that way becomes the front.'}</p>
                </div>
                <input type="checkbox" role="switch" className="ms-switch" aria-label="Front follows me" checked={spatial.frontFollows} onChange={(e) => updateSpatial({ frontFollows: e.target.checked })} />
              </label>
            </div>
          )}
          {trackState.error && <p className="ms-tz-note danger">{trackState.error}</p>}
        </div>
      </div>}
    </section>
  )
}

export function SoundSection() {
  const { db } = useDatabase()
  const refs = useRefs()
  const sound = useSound()
  const { go } = useShell()
  const result = useMemo(
    () => (db && refs ? soundCurve({ catalog: db.catalog, refs, fit: loadFit(), airMode: airMode() }, sound) : null),
    [db, refs, sound],
  )
  const device = sound.deviceId && db ? db.catalog.byId.get(sound.deviceId) : undefined
  const targets = db ? targetsFor(db.catalog, sound.deviceId) : []
  const family = db ? familyOf(db.catalog, sound.deviceId) : 'iem'
  const aimDevice = sound.aim.kind === 'device' && db ? db.catalog.byId.get(sound.aim.id) : undefined
  const aimIsOpen = aimDevice && kindOfIem(aimDevice) === 'headphones' && (aimDevice.back === 'open' || aimDevice.back === 'semi-open')
  const ms = linearLatencyMs(engineSampleRate())
  const setAim = (kind: 'off' | 'target' | 'device') =>
    setSound({ aim: kind === 'off' ? { kind } : kind === 'target' ? { kind, name: (targets.find((t) => t.name === DEFAULT_TARGET[family]) ?? targets[0])?.name ?? '' } : sound.aim.kind === 'device' ? sound.aim : { kind: 'off' }, bypass: false })

  return (
    <>
      {db && (
        <section className={`ms-snd${sound.aim.kind !== 'off' ? ' on' : ''}`}>
          <div className="ms-snd-head">
            <Icon name="graphic_eq" />
            <div className="grow">
              <h3>Sound</h3>
              <p>Make what you listen on sound like a target or another device. Your EQ below adds on top.</p>
            </div>
          </div>

          <div className="ms-snd-row">
            <small>What you listen on</small>
            {device ? (
              <div className="ms-tz-device">
                <b className="grow">{device.name}</b>
                <span className="ms-snd-kind">{kindDetail(kindOfIem(device), device.back)}</span>
                <button type="button" className="ms-btn text" onClick={() => go({ page: 'settings', section: 'gear' })}>Change in My gear</button>
              </div>
            ) : (
              <DevicePicker db={db} kinds={LISTEN_KINDS} label="Search what you listen on" onPick={(id) => { if (sound.aim.kind === 'target') setSound({ aim: { kind: 'off' } }); setActive(id) }} />
            )}
          </div>

          <div className="ms-snd-row">
            <small>Make it sound like</small>
            <div className="ms-tz-seg" role="radiogroup" aria-label="Aim">
              {(['off', 'target', 'device'] as const).map((k) => (
                <button type="button" key={k} role="radio" aria-checked={sound.aim.kind === k} className={sound.aim.kind === k ? 'on' : ''} onClick={() => setAim(k)}>
                  {k === 'off' ? 'Off' : k === 'target' ? family === 'headphone' ? 'A headphone target' : family === 'room' ? 'A room target' : 'An in-ear target' : 'Another device'}
                </button>
              ))}
            </div>
          </div>

          {sound.aim.kind === 'target' && (
            <div className="ms-snd-targets" role="radiogroup" aria-label="Target">
              {targets.map((t) => {
                const on = sound.aim.kind === 'target' && sound.aim.name === t.name
                return (
                  <button type="button" key={t.name} role="radio" aria-checked={on} className={`ms-snd-target${on ? ' on' : ''}`} onClick={() => setSound({ aim: { kind: 'target', name: t.name } })}>
                    <b>{t.name}</b>
                    <small>{t.note}</small>
                  </button>
                )
              })}
            </div>
          )}

          {sound.aim.kind === 'device' && (
            <div className="ms-snd-row">
              {aimDevice ? (
                <div className="ms-tz-device">
                  <b className="grow">{aimDevice.name}</b>
                  <span className="ms-snd-kind">{kindDetail(kindOfIem(aimDevice), aimDevice.back)}</span>
                  <button type="button" className="ms-btn text" onClick={() => setSound({ aim: { kind: 'device', id: '' } })}>Change</button>
                </div>
              ) : (
                <DevicePicker db={db} kinds={family === 'room' ? ROOM_KINDS : KINDS} label="Search the device to sound like" onPick={(id) => setSound({ aim: { kind: 'device', id }, bypass: false })} />
              )}
            </div>
          )}

          {sound.aim.kind !== 'off' && result && (
            <>
              <SoundGraph grid={db.catalog.data.grid} r={result} />
              <div className="ms-snd-row">
                <small>Strength <b>{sound.strength} %</b></small>
                <Slider thick min={0} max={100} step={5} value={sound.strength} label="Strength" onChange={(v) => setSound({ strength: v })} />
              </div>
              <div className="ms-snd-grid">
                <div className="ms-snd-row">
                  <small>How far to correct</small>
                  <div className="ms-tz-seg" role="radiogroup" aria-label="How far to correct">
                    <button type="button" className={sound.fit === 'full' ? 'on' : ''} onClick={() => setSound({ fit: 'full' })}>Full correction</button>
                    <button type="button" className={sound.fit === 'best' ? 'on' : ''} onClick={() => setSound({ fit: 'best' })}>Best fit</button>
                  </div>
                  <p className="ms-tz-note">
                    {sound.fit === 'best' && result.best
                      ? `${result.best.beforeDb.toFixed(1)} → ${result.best.afterDb.toFixed(1)} dB from the aim, ${result.best.eq.filters.length} wide filters: only what the measurements agree on.`
                      : 'Follows the measurements as closely as the filter allows.'}
                  </p>
                </div>
                <div className="ms-snd-row">
                  <small>Phase</small>
                  <div className="ms-tz-seg" role="radiogroup" aria-label="Phase">
                    <button type="button" className={sound.phase === 'minimum' ? 'on' : ''} onClick={() => setSound({ phase: 'minimum' })}>Minimum</button>
                    <button type="button" className={sound.phase === 'linear' ? 'on' : ''} onClick={() => setSound({ phase: 'linear' })}>Linear</button>
                  </div>
                  <p className="ms-tz-note">{sound.phase === 'linear' ? `No phase shift; adds ${ms.toFixed(0)} ms of delay (fine for music, noticeable in games or video).` : 'No added delay; a little phase shift where the EQ moves quickly.'}</p>
                </div>
              </div>
              <p className="ms-tz-note">
                {result.treble === 'full'
                  ? 'Full treble detail: both are the same kind and their measurements agree up top.'
                  : 'Treble smoothed above 6 kHz: the two are different kinds, or their measurements disagree up there, so finer detail would be guesswork.'}
                {!sound.deviceId && ' No device set: your listening gear is assumed to match the target.'}
              </p>
              {aimIsOpen && family !== 'headphone' && (
                <label className="ms-tz-toggle">
                  <input type="checkbox" className="ms-switch" checked={sound.space} onChange={(e) => setSound({ space: e.target.checked })} />
                  <span>Open-back space (a little sound reaching the other ear, as an open headphone does)</span>
                </label>
              )}
            </>
          )}
        </section>
      )}
      <SpatialCrossfeedSection part="spatial" />
    </>
  )
}
