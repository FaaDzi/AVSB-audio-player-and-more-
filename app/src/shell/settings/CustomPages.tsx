import { openHrtfTestOnArrival, SpatialCrossfeedSection } from '../sound/SoundSection'
import { version } from '../../../package.json'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isAndroid, saveFile } from '../../platform'
import { runEqProbe } from '../sound/eqProbe' // TEMP §128 R1.1
import { useLibrary } from '../library'
import { createPortal } from 'react-dom'
import { Chip, Dialog, Icon, IconButton, Menu, PickSheet, useLongPress } from '../ui'
import { useShell } from '../context'
import { Slider } from '../PlayerBar'
import { BANDS, carryOver, DEFAULT_POLAR, DEFAULT_SHAPER, EQ_DEFAULT, eqFilters, fitBandCount, getPresets, presetFields, presetFrom, readPreset, setEq, setPresets, useEq, withPreset, type EqState, type SavedPreset, type PolarParams, type ShaperParams } from '../eqState'
import { generateEqualizerApoConfig } from './SavedEqPage'
import { getGear } from '../sound/gear'
import {
  addProfileItem,
  applyProfileItem,
  clearSessionAutosave,
  getSessionAutosave,
  isHeadphoneDevice,
  isSpeakerDevice,
  removeProfileItem,
  targetListFor,
  setSessionAutosave,
  toggleProfileTarget,
  useGearProfile,
} from '../sound/gearProfiles'
import { loadDatabase, type Database } from '../database/catalog'
import { kindOfIem } from '../../data/catalog'
import { DevicePickerModal } from '../sound/AudioProfileSheet'
import { getSetting, setSetting, useSettings } from './store'
import { chainDb, type Biquad } from '../../eq/biquad'
import { clearCrash, clearLogs, lastCrash, logLine, useLogs } from '../logs'
import { host, type AppProcessMetric } from '../host'
import { PROVIDERS } from '../metadata'
import { hearingNote, loadHearing, saveHearing, summarise } from '../../hearing/hearing'
import { AudioToolsPage, playDiagnosticTone } from '../sound/AudioTools'
import { BALANCE_BANDS, bandCurves, setChannels, useChannels } from '../sound/channels'
import { AutoEqCard, EqGraph, FilterCards, FineTuneCard, ImportDeviceDialog, TargetPills, SWEEP_FULL, SWEEP_TREBLE, getLab, setLab, useHrtfTilt } from './EqStudio'
import { curveAt, eqScene, TUNE_STEP_DB, tuneAt, type AutoEqResult } from '../eqStudio'
import { setTone as playToneAt, stopTone } from '../eqTone'
import { gearName, isPhoneSpeaker, loadPhoneSpeakers, phoneSpeakerDb, phoneSpeakerLabel } from '../sound/phoneSpeaker'
import { phoneLink } from '../linkClient'
import { SongCacheRow } from './DataNetworkSection'
import { checkNow, getUpdate, type Update } from '../updates'
import { PEQ_MAX_FILTERS, tidyFilter } from '../../eq/peq'
import { useRefs } from '../tournament/engine'
import { currentSound, setPaused } from '../engine'
import { setSound, useSound } from '../sound/soundState'
import { loadFit } from '../../fit/fit'
import { rememberAutoEq } from '../sound/autoEqFollow'
import { airMode } from '../../audio/filter'
import { resolveStyleScope, type ThemeStyleScope } from '../theme'

/** The top-right corner of the Settings title bar. A page puts its own icons there. */
export const HeaderSlot = createContext<HTMLElement | null>(null)
/** Swaps the open Settings page for a sibling (same back trail), so the title follows the Equalizer's view chips. */
export const SwapPage = createContext<((id: string) => void) | null>(null)

function HeaderActions({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlot)
  return slot ? createPortal(children, slot) : null
}

export const PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 0, 2, 4, 5, 6],
  Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  Speech: [-8, -6, -2, 1, 2, 3, 4, 3, 0, -3],
  Rock: [4, 3, 1, 0, -1, 0, 1, 3, 4, 4],
  Pop: [-1, 0, 2, 3, 4, 3, 1, 0, -1, -1],
  Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  Classical: [4, 3, 2, 1, 0, 0, 0, 2, 3, 4],
  Electronic: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5],
  Acoustic: [4, 3, 2, 1, 1, 1, 2, 3, 3, 2],
}
/** The graph's frequencies when there's no device data to bring its own grid. */
const PLAIN_GRID = Array.from({ length: 200 }, (_, i) => 20 * 1000 ** (i / 199))
const freq = (hz: number) => (hz >= 1000 ? (hz % 1000 === 0 && hz >= 10000 ? `${hz / 1000}k` : `${(hz / 1000).toFixed(1)}k`) : String(hz))

// the chart's frequency axis runs from 20 Hz to 20 kHz on a log scale

function EqShaperPads({
  params,
  onChange,
}: {
  params: ShaperParams
  onChange: (patch: Partial<ShaperParams>) => void
}) {
  const [activePad, setActivePad] = useState<'bass' | 'mid' | 'treble'>('mid')

  const handlePointer = (pad: 'bass' | 'mid' | 'treble', e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.max(0, Math.min(1, v))
    const nx = clamp((e.clientX - rect.left) / rect.width)
    const ny = clamp((e.clientY - rect.top) / rect.height)
    const gain = +((1 - ny * 2) * 12).toFixed(1)

    if (pad === 'bass') {
      const freqVal = Math.round(40 * (200 / 40) ** nx)
      onChange({ bassGain: gain, bassFreq: freqVal })
    } else if (pad === 'mid') {
      const freqVal = Math.round(300 * (3500 / 300) ** nx)
      onChange({ midGain: gain, midFreq: freqVal })
    } else {
      const freqVal = Math.round(5000 * (14000 / 5000) ** nx)
      onChange({ trebleGain: gain, trebleFreq: freqVal })
    }
  }

  const bassX = Math.max(0, Math.min(1, Math.log(params.bassFreq / 40) / Math.log(200 / 40))) * 100
  const bassY = Math.max(0, Math.min(1, (12 - params.bassGain) / 24)) * 100

  const midX = Math.max(0, Math.min(1, Math.log(params.midFreq / 300) / Math.log(3500 / 300))) * 100
  const midY = Math.max(0, Math.min(1, (12 - params.midGain) / 24)) * 100

  const trebleX = Math.max(0, Math.min(1, Math.log(params.trebleFreq / 5000) / Math.log(14000 / 5000))) * 100
  const trebleY = Math.max(0, Math.min(1, (12 - params.trebleGain) / 24)) * 100

  const fmtHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k` : `${Math.round(hz)}`)
  const fmtDb = (g: number) => `${g > 0 ? '+' : g < 0 ? '−' : ''}${Math.abs(g).toFixed(1)} dB`

  const pads: {
    id: 'bass' | 'mid' | 'treble'
    title: string
    hz: number
    gain: number
    x: number
    y: number
    reset: Partial<ShaperParams>
  }[] = [
    { id: 'bass', title: 'Bass', hz: params.bassFreq, gain: params.bassGain, x: bassX, y: bassY, reset: { bassGain: 0, bassFreq: 80 } },
    { id: 'mid', title: 'Mid', hz: params.midFreq, gain: params.midGain, x: midX, y: midY, reset: { midGain: 0, midFreq: 1000 } },
    { id: 'treble', title: 'Treble', hz: params.trebleFreq, gain: params.trebleGain, x: trebleX, y: trebleY, reset: { trebleGain: 0, trebleFreq: 10000 } },
  ]

  return (
    <div className="ms-eq-shaper">
      {pads.map((p) => (
        <div className="ms-eq-pad-wrap" key={p.id}>
          <div className="ms-eq-pad-head">
            <span className="ms-eq-pad-title">{p.title}</span>
            <span className={`ms-eq-pad-coord-badge${p.gain !== 0 ? ' active' : ''}`}>
              {fmtHz(p.hz)} Hz · {fmtDb(p.gain)}
            </span>
          </div>
          <div
            className={`ms-eq-pad ${p.id}${activePad === p.id ? ' focused' : ''}`}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId)
              setActivePad(p.id)
              handlePointer(p.id, e)
            }}
            onPointerMove={(e) => {
              if (activePad === p.id && (e.buttons & 1)) handlePointer(p.id, e)
            }}
            onDoubleClick={() => onChange(p.reset)}
          >
            <div className="ms-eq-pad-grid" />
            <span className="ms-eq-pad-label y">Gain</span>
            <span className="ms-eq-pad-label x">Freq</span>
            <div className="ms-eq-puck" style={{ left: `${p.x}%`, top: `${p.y}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function EqPolarRadar({
  params,
  onChange,
  onFinalize,
}: {
  params: PolarParams
  onChange: (patch: Partial<PolarParams>) => void
  onFinalize: () => void
}) {
  const dragging = useRef(false)

  const handlePointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const cx = rect.width / 2
    const cy = rect.height / 2
    const dx = e.clientX - rect.left - cx
    const dy = e.clientY - rect.top - cy
    const rMax = cx
    const dist = Math.hypot(dx, dy)
    const scale = dist > rMax ? rMax / dist : 1
    const x = +((dx * scale) / rMax).toFixed(2)
    const y = +(-(dy * scale) / rMax).toFixed(2)
    onChange({ x, y })
  }

  const puckX = (params.x * 0.5 + 0.5) * 100
  const puckY = (-params.y * 0.5 + 0.5) * 100

  const coordStr = params.blind
    ? 'Blind Mode — listen & drag by ear'
    : `X ${params.x > 0 ? '+' : ''}${params.x.toFixed(2)} · Y ${params.y > 0 ? '+' : ''}${params.y.toFixed(2)}`

  return (
    <div className="ms-eq-polar-wrap">
      <span className={`ms-eq-polar-coord-badge${params.blind ? ' blind' : ''}`}>{coordStr}</span>

      <div
        className={`ms-eq-polar-stage${params.blind ? ' blind' : ''}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId)
          dragging.current = true
          handlePointer(e)
        }}
        onPointerMove={(e) => {
          if (dragging.current) handlePointer(e)
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onDoubleClick={() => onChange({ x: 0, y: 0 })}
      >
        <div className="ms-eq-polar-cross" />
        {!params.blind && (
          <>
            <span className="ms-eq-polar-axis n">Bright / Air</span>
            <span className="ms-eq-polar-axis s">Warm / Bass</span>
            <span className="ms-eq-polar-axis w">V-Shape</span>
            <span className="ms-eq-polar-axis e">Vocal</span>
          </>
        )}
        <div className="ms-eq-polar-puck" style={{ left: `${puckX}%`, top: `${puckY}%` }} />
      </div>

      <div className="ms-eq-polar-bottom-bar">
        <div className="ms-eq-polar-actions">
          <button
            type="button"
            aria-pressed={params.blind}
            className={`ms-btn small${params.blind ? ' primary' : ' tonal'}`}
            onClick={() => onChange({ blind: !params.blind })}
          >
            <Icon name={params.blind ? 'visibility_off' : 'visibility'} size={16} />
            Blind Mode
          </button>
          <button
            type="button"
            className="ms-btn tonal small"
            onClick={() => {
              const angle = Math.random() * 2 * Math.PI
              const radius = 0.3 + Math.random() * 0.65
              onChange({ x: +(Math.cos(angle) * radius).toFixed(2), y: +(Math.sin(angle) * radius).toFixed(2) })
            }}
          >
            <Icon name="casino" size={16} />
            Randomize
          </button>
          <button
            type="button"
            className="ms-btn tonal small"
            onClick={() => onChange({ x: 0, y: 0 })}
          >
            Reset
          </button>
          <button
            type="button"
            className="ms-btn primary small"
            onClick={onFinalize}
          >
            Finalize
          </button>
        </div>
      </div>
    </div>
  )
}

const VIEW_PAGE = { eq: 'equalizer', spatial: 'spatial', tools: 'audio-tools', hearing: 'hearing-test', abx: 'blind-abx' } as const

/** One saved EQ behind three views: Basic (3-zone shaper / polar radar), Advanced (graphic bands), and Advanced+ (parametric biquad studio). */
export function Equalizer() {
  const { showToast, go } = useShell()
  const slot = useContext(HeaderSlot)
  const swapPage = useContext(SwapPage)
  const paneTitle = slot?.closest('.ms-settings-pane')?.querySelector('.ms-settings-bigtitle')?.textContent?.trim() ?? ''
  const routedTab =
    paneTitle === 'Crossfeed' || paneTitle === 'Spatial & Crossfeed'
      ? 'spatial'
      : paneTitle === 'Audio Tools & Diagnostics'
        ? 'tools'
        : paneTitle === 'Hearing Check'
          ? 'hearing'
          : paneTitle === 'Ear-Training & Blind ABX'
            ? 'abx'
            : 'eq'
  const [subView, setSubView] = useState<'eq' | 'spatial' | 'tools' | 'hearing' | 'abx'>(routedTab)
  useEffect(() => {
    setSubView(routedTab)
  }, [routedTab])
  const eq = useEq()
  useSettings()
  const activeGear = getGear().active
  const profile = useGearProfile(activeGear)
  const [db, setDb] = useState<Database | null>(null)
  const [addingDevice, setAddingDevice] = useState(false)
  useEffect(() => {
    let live = true
    void loadDatabase().then((loaded) => live && setDb(loaded), () => {})
    return () => { live = false }
  }, [])

  const isHeadphone = useMemo(() => {
    if (isHeadphoneDevice(activeGear)) return true
    if (!db || !activeGear) return false
    const d = db.catalog.byId.get(activeGear)
    return d ? kindOfIem(d) === 'headphones' : false
  }, [db, activeGear])

  const availableTargets = targetListFor(activeGear, isHeadphone)
  const activeGearName = useMemo(() => {
    if (!activeGear) return 'Default Device'
    return gearName(activeGear, db?.catalog.byId.get(activeGear)?.name)
  }, [activeGear, db])

  const autosave = getSessionAutosave(activeGear)
  const saved = getPresets()
  const [naming, setNaming] = useState<{ was: string | null; name: string } | null>(null)
  const [resetting, setResetting] = useState(false)
  const [presetMenu, setPresetMenu] = useState<{ x: number; y: number } | null>(null)
  const importer = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState<SavedPreset | null>(null)
  const mine = saved.find((p) => p.name === eq.preset)
  const { on, mode, preset, count, gains, filters: peq } = eq
  const tone = { preamp: eq.preamp, bass: eq.bass, treble: eq.treble, balance: eq.balance }
  const dyn = { headroom: eq.headroom, limiter: eq.limiter, compressor: eq.compressor }

  const onEqTweaked = (patch: Partial<EqState>) => {
    // §114 F: a change to one of your saved (or imported) EQs keeps its name, so the flag can save over it
    if (mine) {
      setEq({ ...patch, edited: true })
      setSessionAutosave(activeGear, presetFrom({ ...eq, ...patch }, mine.name, activeGear))
      return
    }
    const next = { ...eq, ...patch, preset: 'Custom EQ 1 (Autosaved)' }
    setEq({ ...patch, preset: 'Custom EQ 1 (Autosaved)' })
    setSessionAutosave(activeGear, presetFrom(next, 'Custom EQ 1 (Autosaved)', activeGear))
  }

  const finishNaming = () => {
    const name = naming?.name.trim()
    if (!naming || !name) return
    if (PRESETS[name]) { showToast('A built-in preset already has that name'); return }
    const others = naming.was ? saved.filter((p) => p.name !== naming.was) : saved
    setPresets(withPreset(others, presetFrom(eq, name, activeGear)))
    setEq({ preset: name, edited: false })
    clearSessionAutosave(activeGear)
    showToast(mine && name === mine.name ? `Saved ${name}` : 'Preset saved to App')
    setNaming(null)
  }
  const exportPreset = () => {
    const p = presetFrom(eq, eq.preset, activeGear)
    const file = `${p.name.replace(/[^\w.-]/g, '_')}.eq.json`
    void saveFile(file, new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' })).then(
      () => showToast(`Exported ${file}`),
      (e: unknown) => showToast(`Couldn't export: ${String(e)}`),
    )
  }
  const exportPresetApo = () => {
    const p = presetFrom(eq, eq.preset, activeGear)
    const file = `${p.name.replace(/[^\w.-]/g, '_')}_APO.txt`
    void saveFile(file, new Blob([generateEqualizerApoConfig(p)], { type: 'text/plain;charset=utf-8' })).then(
      () => showToast(`Exported ${file}`),
      (e: unknown) => showToast(`Couldn't export: ${String(e)}`),
    )
  }
  const importPreset = (file: File) => {
    file.text().then((text) => {
      const preset = readPreset(text, file.name)
      if (PRESETS[preset.name]) throw new Error('A built-in preset already has that name')
      // a file from squig.link or Hangout doesn't say what it's for: ask, so the EQ stays tied to its device (§85 B)
      if (preset.device || !db) finishImport(preset)
      else setImporting(preset)
    }).catch((e: Error) => showToast(e.message))
  }
  const finishImport = (preset: SavedPreset) => {
    setPresets(withPreset(getPresets(), preset))
    applySaved(preset)
    showToast(`Added ${preset.name}`)
  }
  const applySaved = (p: (typeof saved)[number]) => setEq(presetFields(p))
  const setTone = (t: typeof tone) => setEq(t)
  const setDyn = (d: typeof dyn) => setEq(d)
  const bands = BANDS[count]

  const applyPreset = (name: string) => {
    if (name === 'Flat' && autosave) {
      setResetting(true)
      return
    }
    setEq({ preset: name, count: 10, gains: PRESETS[name], mode: 'advanced' })
  }
  const setMode = (next: 'basic' | 'advanced' | 'advanced+') => {
    // the sound comes along in every direction (§81 E); a flat mode, or one that already matches, changes nothing
    const carried = carryOver(eq, next)
    setEq({ mode: next, ...carried })
    if (carried) showToast(`Your sound carried over to ${next === 'basic' ? 'Basic (simplified)' : next === 'advanced' ? 'Advanced' : 'Advanced +'}`)
  }
  // ---- the graph and its two steps (plan §84 B, C, E)
  const refs = useRefs()
  const labRaw = getSetting('eqlab')
  const lab = useMemo(() => getLab(activeGear), [activeGear, labRaw]) // eslint-disable-line react-hooks/exhaustive-deps
  const hrtf = useHrtfTilt(db?.catalog.data.grid ?? null, isSpeakerDevice(activeGear) ? 0 : isHeadphone ? 0.5 : 1)
  const scene = useMemo(
    () => (db && refs ? eqScene({ catalog: db.catalog, refs, fit: loadFit(), airMode: airMode() }, activeGear, { ...lab, hrtf: lab.hrtf ? hrtf?.curve ?? null : null }) : null),
    [db, refs, activeGear, lab, hrtf],
  )
  const grid = scene?.grid ?? PLAIN_GRID
  // §97: the phone speaker isn't in the catalog; drawing it flat read as "this speaker is perfect", so the graph
  // shows a typical phone speaker instead (display only: no AutoEQ for it)
  // §106 F: this phone's own measured speakers when its model was measured (Xiaomi 14, Galaxy S21 FE, …)
  const [speakerRows, setSpeakerRows] = useState(0)
  useEffect(() => { void loadPhoneSpeakers().then(() => setSpeakerRows(1)) }, [])
  const speakerDb = useMemo(() => (isPhoneSpeaker(activeGear) ? phoneSpeakerDb(activeGear!, grid, Math.min(screen.width, screen.height) >= 600) : null), [activeGear, grid, speakerRows])
  const eqDb = useMemo(() => chainDb(eqFilters(eq), grid, 48000), [eq, grid])
  const peak = Math.max(0, ...eqDb)
  // the Sound aim, while it's on, is part of what you hear
  const sound = useSound()
  const extraDb = useMemo(() => {
    const curve = sound.aim.kind !== 'off' && !sound.bypass ? currentSound()?.curve : null
    return curve && curve.length === grid.length ? curve : null
  }, [sound, grid, db, refs]) // eslint-disable-line react-hooks/exhaustive-deps
  // L/R view (§78 E5): with per-band balance on, each ear's curve is the EQ plus that ear's band corrections
  const channels = useChannels()
  const ears = useMemo(() => {
    const curves = bandCurves(channels)
    if (!curves) return null
    const ear = (g: number[]) => chainDb(BALANCE_BANDS.map((fc, i) => ({ kind: 'peak' as const, fc, gain: g[i], q: 1 })), grid, 48000)
    return { left: ear(curves.left), right: ear(curves.right) }
  }, [channels, grid])
  const handles = useMemo(
    () => (mode === 'advanced' ? bands.map((hz, i) => ({ hz, db: gains[i] ?? 0 })) : mode === 'advanced+' ? peq.map((f) => ({ hz: f.fc, db: f.gain, q: f.q, kind: f.kind })) : []),
    [mode, bands, gains, peq],
  )
  const moveHandle = (i: number, to: { hz?: number; db?: number }) => {
    if (mode === 'advanced') onEqTweaked({ gains: bands.map((_, k) => (k === i ? Math.max(-12, Math.min(12, to.db ?? gains[k] ?? 0)) : gains[k] ?? 0)) })
    else onEqTweaked({ filters: peq.map((f, k) => (k === i ? tidyFilter({ ...f, fc: to.hz ?? f.fc, gain: to.db ?? f.gain }) : f)) })
  }

  const [selFilter, setSelFilter] = useState<number | null>(0)
  const [graphFolded, setGraphFolded] = useState(false)
  const [fitAllBands, setFitAllBands] = useState(false)
  // scrollable bands: which edges have more faders past them (the fade + arrow hint)
  const bandsScroll = useRef<HTMLDivElement>(null)
  const [bandsMore, setBandsMore] = useState({ left: false, right: false })
  const checkBandsMore = useCallback(() => {
    const el = bandsScroll.current
    const left = !!el && el.scrollLeft > 4
    const right = !!el && el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    setBandsMore((m) => (m.left === left && m.right === right ? m : { left, right }))
  }, [])
  useEffect(() => {
    checkBandsMore()
    const el = bandsScroll.current
    if (!el) return
    const sizes = new ResizeObserver(checkBandsMore)
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [mode, count, fitAllBands, checkBandsMore])

  // The graph stays cleanly readable on phone: opaque card, optional 1-tap fold when scrolling deep into racks.
  const [compact, setCompact] = useState(false)
  // §106 G: the preset bar's AutoEQ button: bring the AutoEQ card into view, and run it on a tap (not on a hold)
  const autoCard = useRef<HTMLDivElement>(null)
  const [autoRun, setAutoRun] = useState(0)
  const holdAuto = useLongPress()
  const showAuto = (run: boolean) => {
    autoCard.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (run) setAutoRun((n) => n + 1)
  }
  const [pinned, setPinned] = useState(false)
  const sentinel = useRef<HTMLDivElement>(null)
  const hero = useRef<HTMLDivElement>(null)
  const spacer = useRef<HTMLDivElement>(null)
  const rest = useRef({ hero: 0, graph: 0 })
  const fit = useRef((_switch = true) => {})
  useEffect(() => {
    let frame = 0
    const check = (switchLayout = true) => {
      frame = 0
      const [mark, pinnedEl, pad] = [sentinel.current, hero.current, spacer.current]
      const plot = pinnedEl?.querySelector<HTMLElement>('.ms-eqg-plot')
      if (!mark || !pinnedEl || !pad) return
      const isPhonePortrait = Boolean(pinnedEl.closest('.ms-window.phone')) && window.innerHeight > 540
      if (!isPhonePortrait || graphFolded || !plot) {
        pinnedEl.style.removeProperty('--eqg-shrink')
        pinnedEl.style.removeProperty('--eqg-fade')
        pad.style.height = '0px'
        setPinned(false)
        if (switchLayout) setCompact(false)
        return
      }
      const past = pinnedEl.getBoundingClientRect().top - mark.getBoundingClientRect().top
      if ((past <= 0 || !rest.current.graph) && !pinnedEl.classList.contains('compact')) {
        rest.current = { hero: pinnedEl.offsetHeight, graph: plot.offsetHeight }
      }
      const { graph } = rest.current
      const most = Math.max(0, graph - Math.max(108, graph * 0.58))
      const shrink = Math.max(0, Math.min(most, past))
      pinnedEl.style.setProperty('--eqg-shrink', `${shrink}px`)
      pinnedEl.style.setProperty('--eqg-fade', String(most ? Math.max(0, 1 - shrink / most) : 1))
      setPinned(past > 8)
      if (switchLayout) setCompact(false)
      pad.style.height = `${Math.max(0, rest.current.hero - pinnedEl.offsetHeight)}px`
    }
    fit.current = check
    const onScroll = () => { frame ||= requestAnimationFrame(() => check()) }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => { document.removeEventListener('scroll', onScroll, { capture: true }); cancelAnimationFrame(frame) }
  }, [subView, graphFolded])
  useLayoutEffect(() => fit.current(false), [compact])

  // the test tone, heard through the EQ: a sine only meets the EQ at its own frequency
  const [toneUi, setToneUi] = useState({ hz: 3000, playing: false, sweeping: false, full: false })
  const [held, setHeld] = useState(false)
  const [undo, setUndo] = useState<Biquad[][]>([])
  useEffect(() => {
    if (!toneUi.playing) { stopTone(); return }
    const base = (on ? chainDb(eqFilters(eq), [toneUi.hz], 48000)[0] : 0) + (extraDb ? curveAt(grid, extraDb, toneUi.hz) : 0)
    playToneAt(toneUi.hz, base + (ears ? curveAt(grid, ears.left, toneUi.hz) : 0), base + (ears ? curveAt(grid, ears.right, toneUi.hz) : 0))
  }, [toneUi, eq, on, ears, extraDb, grid])
  useEffect(() => stopTone, [])
  useEffect(() => {
    if (!toneUi.playing || !toneUi.sweeping) return
    // the treble in about 18 s (the whole range in about 48 s), round and round: slow enough to hear a peak go by
    const [lo, hi] = toneUi.full ? SWEEP_FULL : SWEEP_TREBLE
    const t = window.setInterval(() => setToneUi((s) => ({ ...s, hz: s.hz >= hi || s.hz < lo ? lo : s.hz * 2 ** (1 / 48) })), 100)
    return () => window.clearInterval(t)
  }, [toneUi.playing, toneUi.sweeping, toneUi.full])
  const playTone = (playing: boolean) => {
    if (playing) setPaused(true) // a sweep over music tells you nothing
    setToneUi((s) => ({ ...s, playing, sweeping: playing && s.sweeping }))
  }
  const nudge = (dir: 1 | -1) => {
    // the by-ear filters live in Advanced+; another mode's sound comes along first
    const carried = mode === 'advanced+' ? null : carryOver(eq, 'advanced+')
    const from = mode === 'advanced+' ? peq : carried?.filters ?? []
    const next = tuneAt(from, toneUi.hz, dir * TUNE_STEP_DB)
    if (!next) { showToast('All 20 filters are in use'); return }
    setUndo([...undo, from])
    onEqTweaked({ ...carried, mode: 'advanced+', filters: next, on: true })
  }
  // §91 F: Fine-tune's treble and bass steps move one shelf each, in the same Advanced+ filters as the by-ear nudges
  const shelfGain = (kind: 'lowshelf' | 'highshelf') => (mode === 'advanced+' ? peq : []).find((f) => f.kind === kind)?.gain ?? 0
  const setShelf = (kind: 'lowshelf' | 'highshelf', gain: number) => {
    const carried = mode === 'advanced+' ? null : carryOver(eq, 'advanced+')
    const from = mode === 'advanced+' ? peq : carried?.filters ?? []
    const at = from.findIndex((f) => f.kind === kind)
    if (at < 0 && from.length >= PEQ_MAX_FILTERS) { showToast('All 20 filters are in use'); return }
    const next = at >= 0
      ? from.map((f, n) => (n === at ? tidyFilter({ ...f, gain }) : f))
      : [...from, tidyFilter({ kind, fc: kind === 'highshelf' ? 8000 : 105, gain, q: 0.7 })]
    onEqTweaked({ ...carried, mode: 'advanced+', filters: next, on: true })
  }
  // §96 D: the phone speaker's Warmth is one low shelf at 400 Hz in its own Advanced+ filters, capped at +3 dB
  const WARMTH_HZ = 400
  const warmth = (mode === 'advanced+' ? peq : []).find((f) => f.kind === 'lowshelf' && f.fc === WARMTH_HZ)?.gain ?? 0
  const setWarmth = (db: number) => {
    const gain = Math.max(0, Math.min(3, db))
    const carried = mode === 'advanced+' ? null : carryOver(eq, 'advanced+')
    const from = (mode === 'advanced+' ? peq : carried?.filters ?? []).filter((f) => !(f.kind === 'lowshelf' && f.fc === WARMTH_HZ))
    onEqTweaked({ ...carried, mode: 'advanced+', filters: gain ? [...from, tidyFilter({ kind: 'lowshelf', fc: WARMTH_HZ, gain, q: 0.7 })] : from, on: true })
  }
  const lean = (side: 'left' | 'right') => {
    const i = BALANCE_BANDS.reduce((best, hz, k) => (Math.abs(Math.log(hz / toneUi.hz)) < Math.abs(Math.log(BALANCE_BANDS[best] / toneUi.hz)) ? k : best), 0)
    const next = BALANCE_BANDS.map((_, k) => channels.bands[k] ?? 0)
    next[i] = Math.max(-6, Math.min(6, next[i] + (side === 'left' ? 0.5 : -0.5))) // + is right louder
    setChannels({ bands: next, perBand: true })
  }
  const applyAuto = (r: AutoEqResult, targetName: string) => {
    // the correction now lives in the EQ: the Sound aim goes off so it isn't applied twice
    applyProfileItem(null, activeGear)
    setSound({ aim: { kind: 'off' }, bypass: false })
    setUndo([])
    // automatic headroom already makes room for the boosts
    onEqTweaked({ mode: 'advanced+', filters: r.filters, preamp: eq.headroom ? 0 : r.preamp, on: true })
    rememberAutoEq(activeGear, r.filters, eq.headroom ? 0 : r.preamp)
    showToast(`${activeGearName} → ${targetName}: ${r.beforeDb.toFixed(1)} → ${r.afterDb.toFixed(1)} dB off target`)
  }

  const pick = (view: typeof subView) => (swapPage ? swapPage(VIEW_PAGE[view]) : setSubView(view))
  // §86 D: the chips switch the two pages that shape the sound, plus a direct shortcut to Saved EQs
  const navBar = (
    <div className="ms-eq-subnav" role="tablist" aria-label="Audio & Diagnostics views">
      <Chip label="Equalizer" selected={subView === 'eq'} onClick={() => pick('eq')} />
      <Chip label="Spatial" selected={subView === 'spatial'} onClick={() => pick('spatial')} />
      <button type="button" className="ms-chip ms-eq-savedlink" onClick={() => go({ page: 'settings', section: 'saved-eq' })}>
        <Icon name="bookmarks" size={16} />Saved EQs
      </button>
    </div>
  )

  if (subView === 'spatial') {
    return (
      <div className="ms-eq">
        {navBar}
        <SpatialCrossfeedSection part="spatial" onOther={() => go({ page: 'settings', section: 'spatial-360' })} />
      </div>
    )
  }
  if (subView === 'tools') {
    return (
      <div className="ms-eq">
        <AudioToolsPage />
      </div>
    )
  }
  if (subView === 'hearing') {
    return (
      <div className="ms-eq">
        <HearingTestPage />
      </div>
    )
  }
  if (subView === 'abx') {
    return (
      <div className="ms-eq">
        <BlindAbxPage />
      </div>
    )
  }

  const basicSubMode = eq.subMode ?? 'shaper'
  const shaperDirty = Boolean(
    eq.shaper &&
    (eq.shaper.bassGain !== 0 || eq.shaper.midGain !== 0 || eq.shaper.trebleGain !== 0 ||
      eq.shaper.bassFreq !== 80 || eq.shaper.midFreq !== 1000 || eq.shaper.trebleFreq !== 10000)
  )
  const bandsDirty = gains.some((g) => (g ?? 0) !== 0)

  const presetToolbar = (
    <div className="ms-eq-presetbar">
      <button
        type="button"
        className="ms-eq-autobtn"
        aria-label="AutoEQ"
        title="Tap to run AutoEQ · hold for options"
        {...holdAuto(() => showAuto(false))}
        onClick={() => showAuto(true)}
      >
        <Icon name="auto_fix_high" size={20} />
      </button>
      <label className="ms-eq-presetpick">
        <PickSheet
          label="Preset"
          title="Preset"
          value={preset}
          shown={preset}
          onPick={(name) => {
            const mineToo = saved.find((p) => p.name === name)
            if (mineToo) applySaved(mineToo)
            else if (PRESETS[name]) applyPreset(name)
          }}
          groups={[
            { title: `Saved for ${activeGearName}`, options: saved.filter((p) => p.device === activeGear).map((p) => ({ value: p.name, label: p.name, icon: 'equalizer' })) },
            { title: 'Built in', options: Object.keys(PRESETS).map((name) => ({ value: name, label: name })) },
            { title: 'Saved for other gear', options: saved.filter((p) => p.device !== activeGear).map((p) => ({ value: p.name, label: p.name, icon: 'equalizer' })) },
          ]}
        />
      </label>
      {/* §114 F: on your own EQ the name is filled in: keep it to save over it, change it to save a copy */}
      <IconButton icon="bookmark_add" label={mine ? `Save ${mine.name}` : 'Save as a preset'} onClick={() => setNaming({ was: null, name: mine?.name ?? '' })} />
      <IconButton icon="restart_alt" label="Reset" onClick={() => setResetting(true)} />
      <IconButton icon="more_vert" label="More preset options" onClick={(e) => setPresetMenu({ x: e.clientX, y: e.clientY })} />
    </div>
  )

  return (
    <div className="ms-eq">
      <div className="ms-eq-toprow">
        {navBar}
        {presetToolbar}
      </div>

      <div className="ms-eq-studio">
        <div className="ms-eq-main">
          <div ref={sentinel} className="ms-eq-sentinel" />
          <div ref={hero} className={`ms-eq-hero${on ? ' on' : ''}${compact ? ' compact' : ''}${pinned ? ' pinned' : ''}${graphFolded ? ' folded' : ''}`}>
            <div className="ms-eq-head">
              <div className="grow min-w-0">
                <h3>{preset}{mine && eq.edited ? ' •' : ''}</h3>
                <p>
                  <em className="ms-set-badge">{mode === 'basic' ? (basicSubMode === 'shaper' ? '3-Zone' : 'Radar') : mode === 'advanced' ? `${count} bands` : `${peq.length} ${peq.length === 1 ? 'filter' : 'filters'}`}</em>
                  {' '}· Preamp {(tone.preamp - (dyn.headroom ? peak : 0)).toFixed(1)} dB
                </p>
              </div>
              <button
                type="button"
                className="ms-eq-foldbtn"
                aria-label={graphFolded ? 'Expand frequency graph' : 'Collapse frequency graph'}
                title={graphFolded ? 'Expand graph' : 'Minimize graph'}
                onClick={() => setGraphFolded((f) => !f)}
              >
                <Icon name={graphFolded ? 'unfold_more' : 'unfold_less'} size={20} />
              </button>
              {(on || held) && (
                <button
                  type="button"
                  className={`ms-eq-ab${held ? ' held' : ''}`}
                  aria-label="Hold to hear it without the EQ"
                  title="Hold to hear it without the EQ"
                  onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setHeld(true); setEq({ on: false }) }}
                  onPointerUp={() => { if (held) { setHeld(false); setEq({ on: true }) } }}
                  onPointerCancel={() => { if (held) { setHeld(false); setEq({ on: true }) } }}
                >
                  <Icon name="compare" size={19} />
                  <span>A/B</span>
                </button>
              )}
              <input type="checkbox" role="switch" aria-label="Equalizer" className="ms-switch" checked={on} onChange={(e) => setEq({ on: e.target.checked })} />
            </div>
            {!graphFolded && (
              <EqGraph
                on={on}
                compact={compact}
                grid={grid}
                eqDb={eqDb}
                extraDb={extraDb}
                device={speakerDb ?? scene?.device ?? null}
                deviceLabel={speakerDb ? phoneSpeakerLabel(activeGear!, Math.min(screen.width, screen.height) >= 600) : undefined}
                target={scene?.target ?? null}
                ears={ears}
                handles={handles}
                freeHz={mode === 'advanced+'}
                selected={selFilter}
                onSelect={setSelFilter}
                onHandle={moveHandle}
                onHandleQ={mode === 'advanced+' ? (i, k) => onEqTweaked({ filters: peq.map((f, n) => (n === i ? tidyFilter({ ...f, q: f.q * k }) : f)) }) : undefined}
                onAdd={mode === 'advanced+' && peq.length < PEQ_MAX_FILTERS ? (at) => {
                  const idx = peq.length
                  onEqTweaked({ filters: [...peq, tidyFilter({ kind: 'peak', fc: at.hz, gain: at.db, q: 1.4 })] })
                  setSelFilter(idx)
                } : undefined}
                onRemove={mode === 'advanced+' ? (i) => onEqTweaked({ filters: peq.filter((_, n) => n !== i) }) : undefined}
                toneHz={toneUi.playing ? toneUi.hz : null}
                onTone={(hz) => setToneUi((s) => ({ ...s, hz: Math.round(hz), sweeping: false }))}
              />
            )}
          </div>
          <div ref={spacer} className="ms-eq-spacer" />

          {availableTargets.length > 0 && (
            <div className="ms-eq-palette-bar">
              <span className="ms-eq-palette-label">Quick palette</span>
              <TargetPills
                targets={availableTargets}
                items={profile.items}
                activeId={profile.activeItemId ?? null}
                onToggle={(t) => {
                  const was = profile.items.some((i) => i.id === t.id)
                  toggleProfileTarget(t, activeGear)
                  showToast(was ? `Removed ${t.name} from your quick palette` : `Added ${t.name} to your quick palette`)
                }}
                onRemoveDevice={(id) => removeProfileItem(id, activeGear)}
                onAddDevice={() => setAddingDevice(true)}
              />
            </div>
          )}

          {/* Active Mode Selector + Mode Workspace sits directly beneath the graph on both PC and Android! */}
          <div className="ms-eq-workbench">
            <div className="ms-segment-small big ms-eq-mode" role="radiogroup" aria-label="Equalizer mode">
              {(['basic', 'advanced', 'advanced+'] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  role="radio"
                  aria-checked={m === mode}
                  className={m === mode ? 'on' : ''}
                  onClick={() => setMode(m)}
                >
                  {m === 'basic' ? 'Basic' : m === 'advanced' ? 'Advanced' : 'Advanced +'}
                </button>
              ))}
            </div>

            {mode === 'basic' && (
              <section className="ms-eq-mode-card">
                <div className="ms-eq-mode-head">
                  <h3>Sound Shaper</h3>
                  <div className="ms-eq-mode-head-right">
                    {basicSubMode === 'shaper' && shaperDirty && (
                      <button type="button" className="ms-btn text small" onClick={() => onEqTweaked({ shaper: DEFAULT_SHAPER })}>
                        Reset
                      </button>
                    )}
                    <div className="ms-segment-small" role="radiogroup" aria-label="Basic tuning mode">
                      <button
                        type="button"
                        className={basicSubMode === 'shaper' ? 'on' : ''}
                        onClick={() => setEq({ subMode: 'shaper' })}
                      >
                        3-Zone Shaper
                      </button>
                      <button
                        type="button"
                        className={basicSubMode === 'polar' ? 'on' : ''}
                        onClick={() => setEq({ subMode: 'polar' })}
                      >
                        Blind Taste Radar
                      </button>
                    </div>
                  </div>
                </div>

                {basicSubMode === 'shaper' ? (
                  <EqShaperPads
                    params={eq.shaper ?? DEFAULT_SHAPER}
                    onChange={(shaperPatch) =>
                      onEqTweaked({
                        shaper: { ...(eq.shaper ?? DEFAULT_SHAPER), ...shaperPatch },
                      })
                    }
                  />
                ) : (
                  <EqPolarRadar
                    params={eq.polar ?? DEFAULT_POLAR}
                    onChange={(polarPatch) =>
                      onEqTweaked({
                        polar: { ...(eq.polar ?? DEFAULT_POLAR), ...polarPatch },
                      })
                    }
                    onFinalize={() => {
                      showToast('Taste curve finalized & applied as active EQ profile!')
                      onEqTweaked({ preset: 'Finalized Taste' })
                    }}
                  />
                )}
              </section>
            )}

            {mode === 'advanced' && (
              <section className="ms-eq-mode-card">
                <div className="ms-eq-mode-head">
                  <h3>Graphic Bands</h3>
                  <div className="ms-eq-mode-head-right">
                    {count >= 15 && (
                      <button
                        type="button"
                        className={`ms-chip${fitAllBands ? ' on' : ''}`}
                        onClick={() => setFitAllBands((v) => !v)}
                        title={fitAllBands ? 'Switch to scrollable finger-sized faders' : 'Fit all bands on screen at once'}
                      >
                        <Icon name={fitAllBands ? 'fit_screen' : 'view_column'} size={15} />
                        {fitAllBands ? 'Fit all' : 'Scrollable'}
                      </button>
                    )}
                    {bandsDirty && (
                      <button
                        type="button"
                        className="ms-btn text small"
                        onClick={() => onEqTweaked({ gains: BANDS[count].map(() => 0) })}
                      >
                        Zero
                      </button>
                    )}
                    <div className="ms-segment-small" role="radiogroup" aria-label="Number of bands">
                      {[5, 10, 15, 31].map((n) => (
                        <button
                          type="button"
                          key={n}
                          role="radio"
                          aria-checked={n === count}
                          className={n === count ? 'on' : ''}
                          onClick={() => {
                            if (n === count) return
                            const nextGains = fitBandCount(eq, n)
                            setEq({ count: n, gains: nextGains })
                          }}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className={`ms-eq-row-scroll-wrap${bandsMore.left ? ' more-left' : ''}${bandsMore.right ? ' more-right' : ''}`}>
                <span className="ms-eq-scroll-hint left" aria-hidden="true"><Icon name="chevron_left" size={20} /></span>
                <span className="ms-eq-scroll-hint right" aria-hidden="true"><Icon name="chevron_right" size={20} /></span>
                <div ref={bandsScroll} onScroll={checkBandsMore} className={`ms-eq-row-scroll${count >= 15 && !fitAllBands ? ' scrollable' : ''}`}>
                  <div className={`ms-eq-row${count >= 31 && fitAllBands ? ' dense' : ''}${count >= 15 && !fitAllBands ? ' spacious' : ''}`}>
                    {bands.map((hz, i) => {
                      const g = gains[i] ?? 0
                      const pct = ((g + 12) / 24) * 100
                      const fillBottom = Math.min(50, pct)
                      const fillHeight = Math.abs(pct - 50)
                      return (
                        <label
                          className={`ms-eq-band${g !== 0 ? ' active' : ''}`}
                          key={hz}
                          onDoubleClick={() => {
                            const next = [...gains]
                            next[i] = 0
                            onEqTweaked({ gains: next })
                          }}
                        >
                          <span className="ms-eq-band-db">{g > 0 ? `+${g.toFixed(1)}` : g.toFixed(1)}</span>
                          <span
                            className="ms-vslider"
                            style={{
                              '--pct': `${pct}%`,
                              '--fill-b': `${fillBottom}%`,
                              '--fill-h': `${fillHeight}%`,
                            } as React.CSSProperties}
                          >
                            <input
                              type="range"
                              min={-12}
                              max={12}
                              step={0.5}
                              value={g}
                              aria-label={`${freq(hz)} Hz`}
                              onChange={(e) => {
                                const next = [...gains]
                                next[i] = Number(e.target.value)
                                onEqTweaked({ gains: next })
                              }}
                            />
                          </span>
                          <span className="ms-eq-band-hz">{freq(hz)}</span>
                        </label>
                      )
                    })}
                  </div>
                </div>
                </div>
              </section>
            )}

            {mode === 'advanced+' && (
              <section className="ms-eq-mode-card">
                <FilterCards
                  filters={peq}
                  selected={selFilter}
                  onSelect={setSelFilter}
                  onChange={(filters) => onEqTweaked({ filters })}
                />
              </section>
            )}
          </div>
        </div>

        <aside className="ms-eq-rail">
          {db && (
            <div ref={autoCard} className="ms-eq-autocard">
              <AutoEqCard
                run={autoRun}
                db={db}
                deviceId={activeGear}
                deviceName={activeGearName}
                lab={lab}
                scene={scene}
                hrtfName={hrtf?.name ?? null}
                onLab={(patch) => setLab(activeGear, patch)}
                onApply={applyAuto}
                onPickGear={() => go({ page: 'settings', section: 'gear' })}
                onPickHrtf={() => { openHrtfTestOnArrival(); go({ page: 'settings', section: 'spatial-immersion' }) }}
                warmth={warmth}
                onWarmth={setWarmth}
              />
            </div>
          )}

          <FineTuneCard
            hz={toneUi.hz}
            playing={toneUi.playing}
            sweeping={toneUi.sweeping}
            fullRange={toneUi.full}
            onFullRange={(full) => setToneUi((s) => ({ ...s, full }))}
            canUndo={undo.length > 0}
            onHz={(hz) => setToneUi((s) => ({ ...s, hz }))}
            onPlay={playTone}
            onSweep={(sweeping) => { if (sweeping && !toneUi.playing) setPaused(true); setToneUi((s) => ({ ...s, sweeping, playing: s.playing || sweeping })) }}
            onNudge={nudge}
            onLean={lean}
            onUndo={() => { onEqTweaked({ mode: 'advanced+', filters: undo[undo.length - 1] }); setUndo(undo.slice(0, -1)) }}
            treble={shelfGain('highshelf')}
            bass={shelfGain('lowshelf')}
            onShelf={setShelf}
          />

          <section className="ms-eqlab ms-eq-rackcard">
            <header className="ms-eq-rackhead">
              <Icon name="tune" size={20} />
              <h3>Tone &amp; stereo</h3>
              {(tone.preamp !== 0 || tone.bass !== 0 || tone.treble !== 0 || tone.balance !== 0) && (
                <button
                  type="button"
                  className="ms-btn text small"
                  onClick={() => setTone({ preamp: 0, bass: 0, treble: 0, balance: 0 })}
                >
                  Reset
                </button>
              )}
            </header>
            <div className="ms-set-group compact">
              <ToneRow icon="volume_up" label="Preamp" sub={`Input gain after headroom: ${(tone.preamp - (dyn.headroom ? peak : 0)).toFixed(1)} dB`} value={tone.preamp} unit=" dB" min={-24} max={12} onChange={(preamp) => setTone({ ...tone, preamp })} />
              <ToneRow icon="speaker" label="Bass" value={tone.bass} unit=" dB" min={-12} max={12} onChange={(bass) => setTone({ ...tone, bass })} />
              <ToneRow icon="music_note" label="Treble" value={tone.treble} unit=" dB" min={-12} max={12} onChange={(treble) => setTone({ ...tone, treble })} />
              <ToneRow icon="surround_sound" label="Balance" value={tone.balance} unit="%" min={-100} max={100} digits={0} onChange={(balance) => setTone({ ...tone, balance })} />
            </div>
          </section>

          <section className="ms-eqlab ms-eq-rackcard">
            <header className="ms-eq-rackhead">
              <Icon name="graphic_eq" size={20} />
              <h3>Dynamics</h3>
            </header>
            <div className="ms-set-group compact">
              <DynRow icon="download" label="Automatic headroom" sub="Reduce input gain to make room for boosted frequencies." on={dyn.headroom} onChange={(headroom) => setDyn({ ...dyn, headroom })} />
              <DynRow icon="shield" label="Peak limiter" sub="Keep peaks below -0.5 dBFS to reduce clipping." on={dyn.limiter} onChange={(limiter) => setDyn({ ...dyn, limiter })} />
              <DynRow icon="compress" label="Compressor" sub="Reduce the difference between quiet and loud passages." on={dyn.compressor} onChange={(compressor) => setDyn({ ...dyn, compressor })} />
              {/* §113 check: these lost their UI with the old Sound section */}
              <DynRow icon="timeline" label="Linear phase" sub="No phase shift; adds some delay (fine for music, not for video)." on={sound.phase === 'linear'} onChange={(on) => setSound({ phase: on ? 'linear' : 'minimum' })} />
              {sound.aim.kind !== 'off' && (
                <>
                  <DynRow icon="tune" label="Best fit" sub="Correct only what an EQ can match well, instead of everything." on={sound.fit === 'best'} onChange={(on) => setSound({ fit: on ? 'best' : 'full' })} />
                  <DynRow icon="headphones" label="Open-back space" sub="Add an open-back's sense of space when the aim is one." on={sound.space} onChange={(space) => setSound({ space })} />
                </>
              )}
              {dyn.compressor && (
                <>
                  <ToneRow icon="vertical_align_center" label="Threshold" value={eq.threshold} unit=" dB" min={-60} max={0} digits={0} onChange={(threshold) => setEq({ threshold })} />
                  <ToneRow icon="compress" label="Ratio" value={eq.ratio} unit=":1" min={1} max={20} onChange={(ratio) => setEq({ ratio })} />
                  <ToneRow icon="timer" label="Attack" value={eq.attack} unit=" ms" min={1} max={100} digits={0} onChange={(attack) => setEq({ attack })} />
                  <ToneRow icon="history" label="Release" value={eq.release} unit=" ms" min={20} max={1000} digits={0} onChange={(release) => setEq({ release })} />
                </>
              )}
            </div>
          </section>
        </aside>
      </div>

      <input
        ref={importer}
        type="file"
        hidden
        accept=".json,.txt"
        aria-label="Import preset"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) importPreset(file)
        }}
      />
      {presetMenu && <Menu x={presetMenu.x} y={presetMenu.y} onClose={() => setPresetMenu(null)} items={[
        { label: 'Import preset (.json / .txt)', icon: 'file_open', onSelect: () => importer.current?.click() },
        { label: 'Export preset (.eq.json)', icon: 'ios_share', onSelect: exportPreset },
        { label: 'Export Equalizer APO (.txt)', icon: 'description', onSelect: exportPresetApo },
        ...(mode === 'advanced+' && peq.length ? [{ label: 'Clear all filters', icon: 'delete_sweep', danger: true, onSelect: () => onEqTweaked({ filters: [] }) }] : []),
        ...(mine ? [
          { label: 'Rename preset', icon: 'edit', onSelect: () => setNaming({ was: mine.name, name: mine.name }) },
          { label: 'Delete preset', icon: 'delete', onSelect: () => { setPresets(saved.filter((p) => p !== mine)); setEq({ preset: 'Custom' }) } },
        ] : []),
      ]} />}
      {importing && db && (
        <ImportDeviceDialog
          db={db}
          presetName={importing.name}
          activeId={activeGear}
          onDone={(device) => { finishImport(device ? { ...importing, device } : importing); setImporting(null) }}
        />
      )}
      {naming && (
        <Dialog
          title={naming.was ? 'Rename preset' : mine ? `Save ${mine.name}` : 'Save preset'}
          onClose={() => setNaming(null)}
          footer={(
            <>
              <button type="button" className="ms-btn text" onClick={() => setNaming(null)}>Cancel</button>
              <button type="button" className="ms-btn text" onClick={finishNaming}>{!naming.was && mine && naming.name.trim() !== mine.name ? 'Save as new' : 'Save'}</button>
            </>
          )}
        >
          <input className="ms-input" autoFocus placeholder="Preset name" aria-label="Preset name" value={naming.name} onChange={(e) => setNaming({ ...naming, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') finishNaming() }} />
        </Dialog>
      )}
      {resetting && (
        <Dialog
          title={autosave ? "Save this EQ before it's gone forever?" : 'Reset equalizer?'}
          onClose={() => setResetting(false)}
          footer={(
            <>
              <button type="button" className="ms-btn text" onClick={() => setResetting(false)}>
                Cancel
              </button>
              {autosave && (
                <button
                  type="button"
                  className="ms-btn primary"
                  onClick={() => {
                    setResetting(false)
                    setNaming({ was: null, name: 'Custom EQ 1' })
                  }}
                >
                  Save to App Presets
                </button>
              )}
              <button
                type="button"
                className={`ms-btn text${autosave ? ' danger' : ''}`}
                onClick={() => {
                  clearSessionAutosave(activeGear)
                  setEq({ ...EQ_DEFAULT, on, mode })
                  setResetting(false)
                  showToast('EQ reset to default')
                }}
              >
                {autosave ? 'Discard & Reset' : 'Reset'}
              </button>
            </>
          )}
        >
          <p className="ms-confirm-text">
            {autosave
              ? 'You have unsaved EQ adjustments for this device. Resetting to default will discard them permanently unless saved.'
              : 'Restores a flat curve and the default tone and dynamics. Saved presets are kept.'}
          </p>
        </Dialog>
      )}

      {/* Add Device to Test Dialog */}
      {addingDevice && db && (
        <Dialog title="Add Device to Test" onClose={() => setAddingDevice(false)}>
          <DevicePickerModal
            db={db}
            onPick={(modelId, modelName) => {
              addProfileItem(
                { id: modelId, kind: 'device', name: modelName, strength: 100 },
                activeGear,
              )
              setAddingDevice(false)
              showToast(`Added ${modelName}`)
            }}
          />
        </Dialog>
      )}
    </div>
  )
}

function ToneRow({ icon, label, sub, value, unit, min, max, digits = 1, onChange }: { icon: string; label: string; sub?: string; value: number; unit: string; min: number; max: number; digits?: number; onChange: (v: number) => void }) {
  const zero = min <= 0 && max >= 0 ? 0 : null
  return (
    <div className="ms-set-row column tone" onDoubleClick={() => zero !== null && onChange(zero)}>
      <div className="ms-set-line">
        <Icon name={icon} />
        <span className="grow ms-set-text">{label}{sub && <small>{sub}</small>}</span>
        <span className="ms-value">{value > 0 && zero === 0 ? '+' : ''}{value.toFixed(digits)}{unit}</span>
      </div>
      <Slider thick label={label} min={min} max={max} step={digits ? 0.5 : 1} value={value} onChange={onChange} />
    </div>
  )
}

function DynRow({ icon, label, sub, on, onChange }: { icon: string; label: string; sub: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="ms-set-row toggle clickable">
      <Icon name={icon} />
      <span className="grow ms-set-text">{label}<small>{sub}</small></span>
      <input type="checkbox" role="switch" className="ms-switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </label>
  )
}

const CACHES: [string, string, string, number, number][] = [
  ['App cache directory', 'HTTP responses, WebView data, and other temporary app data.', 'folder', 112.4, 318],
  ['Temporary directory', 'Temporary files from downloads and audio conversion.', 'timer', 0, 0],
  ['Cover image cache', 'Downloaded album and track cover art. Will re-download when viewed.', 'image', 96.1, 402],
  ['Library cover cache', 'Cover art extracted from local music files. Will re-extract on next scan.', 'library_music', 21, 390],
  ['Audio analysis cache', 'Saved spectrograms and analysis results. Will re-analyze on next open.', 'graphic_eq', 12.3, 16],
  ['Offline motion covers', 'Album videos saved with downloads. Removing them keeps your music files and static covers.', 'video_library', 0, 0],
  ['Explore feed cache', 'Explore tab content (new releases, trending). Will refresh on next visit.', 'explore', 3.2, 4],
  ['Track lookup cache', 'Track ID lookups. Clearing may slow next few searches.', 'memory', 0, 0],
]
const size = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`)

export function Storage() {
  const { showToast } = useShell()
  const [sizes, setSizes] = useState(CACHES.map((c) => c[3]))
  const total = sizes.reduce((a, b) => a + b, 0)
  const refresh = () => setSizes(CACHES.map((c) => c[3]))
  return (
    <>
      <HeaderActions><IconButton icon="refresh" label="Refresh stats" onClick={refresh} /></HeaderActions>
      <div className="ms-store-top">
        <h3>Cache overview</h3>
        <b>Estimated cache usage: {size(total)}</b>
        <p>Clearing cache will not remove downloaded music files.</p>
        <div className="ms-chips">
          <button type="button" className="ms-btn tonal" onClick={() => setSizes(sizes.map(() => 0))}><Icon name="delete_sweep" size={20} /> Clear all cache</button>
          <button type="button" className="ms-btn outline" onClick={refresh}><Icon name="refresh" size={20} /> Refresh stats</button>
        </div>
      </div>
      <section className="ms-set-section">
        <h3>Cached Data</h3>
        <div className="ms-set-group">
          {phoneLink && <SongCacheRow />}
          {CACHES.map(([name, sub, icon, , files], i) => (
            <div className="ms-set-row" key={name}>
              <Icon name={icon} />
              <span className="grow ms-set-text">{name}<small>{sub}</small><small>{sizes[i] ? `${size(sizes[i])} in ${files} files` : 'No cached data'}</small></span>
              <button type="button" className="ms-btn text" onClick={() => setSizes(sizes.map((s, j) => (j === i ? 0 : s)))}>Clear</button>
            </div>
          ))}
        </div>
      </section>
      <section className="ms-set-section">
        <h3>Maintenance</h3>
        <div className="ms-set-group">
          <div className="ms-set-row">
            <Icon name="cleaning_services" />
            <span className="grow ms-set-text">Cleanup unused data<small>Remove orphaned download history and library entries for missing files.</small></span>
            <button type="button" className="ms-btn text" onClick={() => showToast('Nothing to clean up in the sample data')}>Clear</button>
          </div>
        </div>
      </section>
    </>
  )
}

const LEVELS = ['ALL', 'DEBUG', 'INFO', 'WARN', 'ERROR']

export function Logs() {
  const { showToast, play, setPlaying } = useShell()
  const library = useLibrary()
  const [level, setLevel] = useState('ALL')
  const [query, setQuery] = useState('')
  const logs = useLogs()
  const [crash, setCrash] = useState(lastCrash)
  const [levelMenu, setLevelMenu] = useState<{ x: number; y: number } | null>(null)
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null)
  const [metrics, setMetrics] = useState<AppProcessMetric[] | null>(null)
  const [metricsBusy, setMetricsBusy] = useState(false)
  const getMetrics = host()?.appMetrics

  const refreshMetrics = () => {
    if (!getMetrics) return
    setMetricsBusy(true)
    void getMetrics()
      .then((rows) => setMetrics(rows))
      .catch(() => {})
      .finally(() => setMetricsBusy(false))
  }

  useEffect(() => {
    refreshMetrics()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getMetrics])

  const all = logs
  const rows = all.filter((l) => (level === 'ALL' || l[1] === level) && l.join(' ').toLowerCase().includes(query.toLowerCase()))
  const errors = rows.filter((l) => l[1] === 'ERROR').length
  const totalPrivateMB = metrics ? metrics.reduce((sum, m) => sum + (m.privateMB ?? m.workingSetMB), 0) : 0
  const copy = () => { void navigator.clipboard?.writeText(rows.map((r) => r.join(' ')).join('\n')); showToast('Logs copied to clipboard') }
  const below = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return { x: r.left, y: r.bottom + 4 }
  }
  return (
    <>
      <HeaderActions>
        <IconButton icon="content_copy" label="Copy logs" onClick={copy} />
        <IconButton icon="more_vert" label="More" onClick={(e) => setMoreMenu(below(e))} />
      </HeaderActions>
      {getMetrics && (
        <section className="ms-set-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 style={{ margin: 0 }}>
              PC Process &amp; Memory Breakdown
              {metrics ? ` · ${totalPrivateMB.toFixed(0)} MB Private` : ''}
            </h3>
            <button type="button" className="ms-btn text" disabled={metricsBusy} onClick={refreshMetrics}>
              <Icon name="refresh" size={16} /> {metricsBusy ? 'Updating…' : 'Refresh'}
            </button>
          </div>
          <div className="ms-set-group">
            {(metrics ?? []).map((m) => (
              <div className="ms-set-row" key={m.pid}>
                <Icon name={m.label.includes('Streaming') ? 'wifi_tethering' : m.label.includes('UI') ? 'web' : m.label.includes('Graphics') ? 'memory' : 'developer_board'} />
                <span className="grow ms-set-text">
                  <span className="ms-set-label">{m.label}</span>
                  <small>
                    PID {m.pid} · {m.privateMB != null ? `${m.privateMB} MB Private · ` : ''}{m.workingSetMB} MB Working Set · CPU {m.cpuPercent}%
                  </small>
                </span>
              </div>
            ))}
            <div className="ms-set-row">
              <Icon name="info" />
              <span className="grow ms-set-text">
                <small>
                  Windows Task Manager groups all AVSB subprocesses under &quot;AVSB&quot; due to Windows PE metadata rules. This table shows exact per-subsystem RAM and CPU usage.
                </small>
              </span>
            </div>
          </div>
        </section>
      )}
        {crash && <div className="ms-crash" role="status">
          <Icon name="error" />
          <div className="grow">
            <b>The app previously crashed</b>
            <p>A crash report was saved. Copy it and send it to the developer to help investigate.</p>
            <small>{crash}</small>
            <div className="ms-crash-actions">
              <button type="button" className="ms-btn" onClick={() => { void navigator.clipboard?.writeText(crash); showToast('Report copied to clipboard') }}><Icon name="content_copy" size={20} /> Copy report</button>
              <button type="button" className="ms-btn text" onClick={() => { clearCrash(); setCrash(null) }}>Dismiss</button>
            </div>
          </div>
        </div>}
      <section className="ms-set-section">
        <h3>Filter</h3>
        <div className="ms-log-filter">
          <div className="ms-log-level">
            <Icon name="filter_list" />
            <span className="grow ms-set-text">Level<small>Filter logs by severity</small></span>
            <button type="button" className="ms-log-dropdown" aria-haspopup="menu" onClick={(e) => setLevelMenu(below(e))}><Icon name="arrow_drop_down" size={20} />{level}</button>
          </div>
          <label className="ms-search small"><Icon name="search" /><input placeholder="Search logs..." aria-label="Search logs" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        </div>
      </section>
      <section className="ms-set-section">
        <h3>Entries ({rows.length})</h3>
        {errors > 0 && (
          <div className="ms-issue">
            <b><Icon name="warning" size={20} /> Issue Summary</b>
            <p>Total errors: {errors}</p>
          </div>
        )}
        <div className="ms-log">
          {/* newest first; Copy keeps time order */}
          {[...rows].reverse().map((l, i) => (
            <div key={i} className={`ms-log-row ${l[1].toLowerCase()}`}>
              <div><span>{l[0]}</span><b>{l[1]}</b><i>{l[2]}</i></div>
              <p>{l[3]}</p>
            </div>
          ))}
          {!rows.length && <p className="ms-settings-none">No logs match.</p>}
        </div>
      </section>
      {levelMenu && <Menu x={levelMenu.x} y={levelMenu.y} onClose={() => setLevelMenu(null)} items={LEVELS.map((x) => ({ label: x, checked: x === level, onSelect: () => setLevel(x) }))} />}
      {moreMenu && <Menu x={moreMenu.x} y={moreMenu.y} onClose={() => setMoreMenu(null)} items={[
        { label: 'Share logs', icon: 'share', onSelect: () => showToast('Sharing does nothing in this layout build') },
        { label: 'Clear logs', icon: 'delete', onSelect: clearLogs },
        // TEMP §128 R1.1: EQ-in-other-apps measurement; remove before 1.1.6 stable
        ...(isAndroid() ? [{ label: 'EQ measurement (temporary)', icon: 'graphic_eq', onSelect: () => { void runEqProbe(library, play, setPlaying, showToast).catch((e: unknown) => { logLine('ERROR', 'EQ', `Probe: ${String(e)}`); showToast(`Measurement stopped: ${String(e)}`) }) } }] : []),
      ]} />}
    </>
  )
}

const SHORTCUTS: [string, [string, string][]][] = [
  ['Controls', [['Play/Pause', 'Space'], ['Next track', 'Ctrl+Right'], ['Previous track', 'Ctrl+Left'], ['Increase volume', 'Ctrl+Up'], ['Decrease volume', 'Ctrl+Down']]],
  ['Navigation', [['Home', 'Ctrl+1'], ['Library', 'Ctrl+2'], ['Tournament', 'Ctrl+3'], ['Database', 'Ctrl+4'], ['Settings', 'Ctrl+,  ·  Ctrl+5'], ['Search', 'Ctrl+F'], ['Back', 'Ctrl+['], ['Refresh', 'Ctrl+R'], ['Close dialog or page', 'Esc']]],
  ['View', [['Lyrics', 'Ctrl+Shift+L'], ['Up next', 'Ctrl+Shift+U'], ['Mini Player', 'Ctrl+Shift+M'], ['Full screen', 'F11'], ['Borderless', 'Ctrl+Shift+B']]],
]

export function Shortcuts() {
  return (
    <>
      {SHORTCUTS.map(([title, rows]) => (
        <section className="ms-set-section" key={title}>
          <h3>{title}</h3>
          <div className="ms-set-group">
            {rows.map(([label, keys]) => <div className="ms-set-row shortcut" key={label}><span className="grow ms-set-text">{label}</span><kbd>{keys}</kbd></div>)}
          </div>
        </section>
      ))}
    </>
  )
}

/** Whose work the app shows or builds on. One row each: what it is, then who to thank. */
const CREDITS: [icon: string, what: string, who: string][] = [
  ['reviews', 'Rankings and review notes', 'Jay Audio (@jayyaudio) ranking list and videos, Fernanda Gunsan, Crinacle, and the other reviewers named on each device page'],
  ['show_chart', 'Measurements', 'squig.link databases of the reviewers named beside each graph; speakers from spinorama.org'],
  ['tune', 'Target curves', 'Harman, IEF Neutral (Crinacle), JM-1 and the other targets by their authors'],
  ['photo_library', 'Product photos', 'The shops and makers named under each photo (Linsoul, HiFiGo, Audio46, Headphone Zone, Apos and others), with a link to the page it came from'],
  ['hearing', 'Ear-tip guide', 'Fernanda Gunsan and Jay Audio'],
  ['surround_sound', 'Virtual speakers', 'HUTUBS head-related transfer functions, TU Berlin (CC BY 4.0); SADIE II KU100, University of York (Apache-2.0)'],
  ['lyrics', 'Lyrics and song details', 'LRCLIB, MusicBrainz, Cover Art Archive, Deezer and iTunes Search'],
  ['music_note', 'Sound effects and transition videos', 'Sounds by Pixabay creators (Pixabay Content License); videos from Vecteezy. Each one is listed in the source'],
  ['code', 'Built with', 'Electron, Capacitor, React, iroh, FFmpeg, MediaPipe, kuromoji'],
  ['design_services', 'Layout reference', 'Mornye, an open-source music player (LGPL-3.0)'],
  ['gavel', 'Fonts and icons', 'Google Sans Flex (OFL) and Material Symbols (Apache 2.0)'],
]

export function About() {
  const { showToast } = useShell()
  const [found, setFound] = useState<Update | null>(null)
  const [checking, setChecking] = useState(false)
  const [share, setShare] = useState<number | null>(null)
  const download = (u: Update) => {
    setShare(0)
    void getUpdate(u, setShare).then((error) => {
      setShare(null)
      if (error) showToast(error)
    })
  }
  const check = () => {
    setChecking(true)
    void checkNow().then((u) => {
      setChecking(false)
      setFound(u)
      if (!u) showToast(`AVSB ${version} is the newest`)
    })
  }
  return (
    <>
      <section className="ms-set-section">
        <div className="ms-set-group">
          <button type="button" className="ms-set-row clickable" disabled={checking || share !== null} onClick={() => (found ? download(found) : check())}>
            <Icon name={found ? 'download' : 'system_update'} />
            <span className="grow ms-set-text">{share !== null ? `Downloading ${Math.round(share * 100)}%` : found ? `Download AVSB ${found.version}` : checking ? 'Checking…' : 'Check for updates'}</span>
            <Icon name="chevron_right" />
          </button>
          <div className="ms-set-row"><Icon name="info" /><span className="grow ms-set-text">AVSB {version}<small>Free software under the GNU GPL 3.0</small></span></div>
        </div>
      </section>
      <section className="ms-set-section">
        <h3>Credits</h3>
        <div className="ms-set-group">
          {CREDITS.map(([icon, what, who]) => (
            <div className="ms-set-row" key={what}><Icon name={icon} /><span className="grow ms-set-text">{what}<small>{who}</small></span></div>
          ))}
        </div>
      </section>
    </>
  )
}

export { Phone, ConnectToPc, LinkPage } from './LinkPage'
export { DataNetworkSection } from './DataNetworkSection'

/** The Network storage empty state. Adding a connection does nothing in this build. */
export function NetworkEmpty() {
  const { showToast } = useShell()
  const add = () => showToast('Add connection does nothing in this layout build')
  return (
    <>
      <HeaderActions>
        <IconButton icon="add" label="Add connection" onClick={add} />
        <IconButton icon="refresh" label="Refresh" onClick={() => showToast('Nothing to refresh yet')} />
      </HeaderActions>
      <div className="ms-net-empty">
        <span className="tile"><Icon name="dns" size={34} /></span>
        <p>Connect to your NAS or music server and browse its folders. Your sign-in details are stored securely on this device.</p>
        <button type="button" className="ms-btn primary full" onClick={add}><Icon name="add" size={20} /> Add connection</button>
      </div>
    </>
  )
}

interface Provider {
  id: string
  name: string
  sub: string
  icon: string
}

const LYRIC_PROVIDERS: Provider[] = [
  { id: 'lrclib', name: 'LRCLIB', sub: 'Open community database. Asked only when a song has no lyrics of its own', icon: 'public' },
]
const META_PROVIDERS: Provider[] = PROVIDERS

const PRIORITY_TEXT = {
  lyrics: { description: 'Enable, disable and reorder lyrics sources. Providers are tried top-to-bottom until lyrics are found.', saved: 'Lyrics provider order saved' },
  metadata: { description: 'Enable, disable and reorder the sources Look up details asks. For each empty field, the first source with a value wins. Tags in the file always come first.', saved: 'Metadata provider order saved' },
}

/** Lyrics and Metadata Provider Priority. onlineLyrics.ts and metadata.ts read the saved order. */
export function PriorityPage({ kind }: { kind: 'lyrics' | 'metadata' }) {
  const { showToast } = useShell()
  const lyrics = kind === 'lyrics'
  const all = lyrics ? LYRIC_PROVIDERS : META_PROVIDERS
  const savedOrder = (): { enabled?: string[]; disabled?: string[] } => {
    try { return JSON.parse(String(getSetting(`${kind}providers`) ?? '{}')) } catch { return {} }
  }
  const byIds = (ids: string[] | undefined) => (ids ?? []).flatMap((id) => all.filter((p) => p.id === id))
  const [enabled, setEnabled] = useState<Provider[]>(() => {
    const s = savedOrder()
    const off = new Set(s.disabled)
    // providers added since the order was saved go at the end
    return [...byIds(s.enabled), ...all.filter((p) => !s.enabled?.includes(p.id) && !off.has(p.id))]
  })
  const [disabled, setDisabled] = useState<Provider[]>(() => byIds(savedOrder().disabled))
  const [dragging, setDragging] = useState<number | null>(null)
  const [changed, setChanged] = useState(false)

  const move = (from: number, to: number) => {
    if (to < 0 || to >= enabled.length || from === to) return
    const next = [...enabled]
    next.splice(to, 0, next.splice(from, 1)[0])
    setEnabled(next)
    setChanged(true)
  }
  const turnOff = (p: Provider) => {
    if (!lyrics && enabled.filter((x) => x.id !== 'coverart').length === 1 && p.id !== 'coverart') { showToast('Keep MusicBrainz or Deezer on'); return }
    setEnabled(enabled.filter((x) => x !== p))
    setDisabled([p, ...disabled])
    setChanged(true)
  }
  const turnOn = (p: Provider) => {
    setDisabled(disabled.filter((x) => x !== p))
    setEnabled([...enabled, p])
    setChanged(true)
  }

  return (
    <>
      {changed && <HeaderActions><button type="button" className="ms-btn text" onClick={() => { setSetting(`${kind}providers`, JSON.stringify({ enabled: enabled.map((p) => p.id), disabled: disabled.map((p) => p.id) })); setChanged(false); showToast(PRIORITY_TEXT[kind].saved) }}>Save</button></HeaderActions>}
      <p className="ms-priority-text">{PRIORITY_TEXT[kind].description}</p>
      <section className="ms-set-section">
        <h3>Enabled ({enabled.length})</h3>
        <ol className="ms-priority">
          {enabled.map((p, i) => (
            <li
              key={p.id}
              className={`${i === 0 ? 'first' : ''}${dragging === i ? ' dragging' : ''}`}
              draggable
              onDragStart={() => setDragging(i)}
              onDragOver={(e) => {
                e.preventDefault()
                if (dragging !== null && dragging !== i) { move(dragging, i); setDragging(i) }
              }}
              onDragEnd={() => setDragging(null)}
            >
              <span className="rank">{i + 1}</span>
              <Icon name={p.icon} />
              <span className="grow ms-set-text">{p.name}<small>{p.sub}</small></span>
              <input type="checkbox" role="switch" aria-label={p.name} className="ms-switch" checked onChange={() => turnOff(p)} />
              <button type="button" className="ms-priority-grip" aria-label={`Move ${p.name}. Use the up and down arrow keys.`} onKeyDown={(e) => {
                if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1) }
                if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1) }
              }}><Icon name="drag_handle" /></button>
            </li>
          ))}
        </ol>
      </section>
      {disabled.length > 0 && (
        <section className="ms-set-section">
          <h3>Disabled ({disabled.length})</h3>
          <ul className="ms-priority off">
            {disabled.map((p) => (
              <li key={p.id}>
                <span className="rank" />
                <Icon name={p.icon} />
                <span className="grow ms-set-text">{p.name}<small>{p.sub}</small></span>
                <input type="checkbox" role="switch" aria-label={p.name} className="ms-switch" checked={false} onChange={() => turnOn(p)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

/** §73.D4 — Theme Mode Scope selector supporting 'gameshow' and 'clean'. */
export function ThemePage() {
  useSettings()
  const scope = resolveStyleScope(getSetting('style'))
  const setScope = (next: ThemeStyleScope) => {
    const label = next === 'gameshow' ? 'Game show' : 'Material'
    setSetting('style', label)
  }
  const options: { id: ThemeStyleScope; title: string; sub: string; icon: string; badge?: string }[] = [
    {
      id: 'gameshow',
      title: 'Game Show / Party',
      sub: 'Full game show stage styling across Home, Library, Tournament, Sidebar, and Player Bar.',
      icon: 'music_note',
      badge: 'Party',
    },
    {
      id: 'clean',
      title: 'Material',
      sub: 'Modern minimalist theme across the entire app.',
      icon: 'palette',
    },
  ]
  return (
    <section className="ms-set-section">
      <h3>Theme Mode Scope</h3>
      <div className="ms-set-group" role="radiogroup" aria-label="Theme Mode Scope">
        {options.map((o) => {
          const on = scope === o.id
          return (
            <button
              type="button"
              key={o.id}
              role="radio"
              aria-checked={on}
              className="ms-set-row clickable"
              onClick={() => setScope(o.id)}
            >
              <Icon name={o.icon} />
              <span className="grow ms-set-text">
                <span className="ms-set-label">
                  {o.title}
                  {o.badge && <em className="ms-set-badge">{o.badge}</em>}
                </span>
                <small>{o.sub}</small>
              </span>
              <span className={`ms-pick-dot${on ? ' on' : ''}`} />
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function SpatialCrossfeedPage() {
  return <SpatialCrossfeedSection part="spatial" />
}

// ---------- §73.A3 Secondary Audio Diagnostics & Guides ----------

const AUDIOGRAM_FREQS = [125, 250, 500, 1000, 2000, 4000, 8000, 12000, 16000] as const
type AudiogramHz = (typeof AUDIOGRAM_FREQS)[number]

interface AudiogramProfile {
  left: Record<AudiogramHz, number>
  right: Record<AudiogramHz, number>
}

const AUDIOGRAM_KEY = 'personal-audiogram-v1'

function defaultAudiogram(): AudiogramProfile {
  const init = () =>
    Object.fromEntries(AUDIOGRAM_FREQS.map((f) => [f, 15])) as Record<AudiogramHz, number>
  return { left: init(), right: init() }
}

function loadAudiogram(): AudiogramProfile {
  try {
    const raw = JSON.parse(localStorage.getItem(AUDIOGRAM_KEY) ?? 'null')
    if (raw && raw.left && raw.right) {
      const def = defaultAudiogram()
      for (const f of AUDIOGRAM_FREQS) {
        if (typeof raw.left[f] === 'number') def.left[f] = raw.left[f]
        if (typeof raw.right[f] === 'number') def.right[f] = raw.right[f]
      }
      return def
    }
  } catch {
    // ignore
  }
  return defaultAudiogram()
}

/**
 * §73.A3 — Interactive Multi-Frequency Hearing Check (125 Hz – 16 kHz)
 * generating a visual personal audiogram curve for Left and Right ears.
 */
export function HearingTestPage() {
  const [profile, setProfile] = useState<AudiogramProfile>(loadAudiogram)
  const [ear, setEar] = useState<'left' | 'right'>('left')
  const [activeHz, setActiveHz] = useState<AudiogramHz>(1000)
  const [levelDb, setLevelDb] = useState<number>(() => loadAudiogram().left[1000])
  const [hearingState, setHearingState] = useState(loadHearing)
  const stopRef = useRef<(() => void) | null>(null)

  useEffect(() => () => { stopRef.current?.() }, [])

  const selectFreq = (hz: AudiogramHz, nextEar = ear) => {
    setActiveHz(hz)
    setLevelDb(profile[nextEar][hz])
  }

  const updateThreshold = (hz: AudiogramHz, targetEar: 'left' | 'right', db: number) => {
    const clamped = Math.max(0, Math.min(70, Math.round(db)))
    setLevelDb(clamped)
    const next: AudiogramProfile = {
      left: { ...profile.left },
      right: { ...profile.right },
    }
    next[targetEar][hz] = clamped
    setProfile(next)
    try {
      localStorage.setItem(AUDIOGRAM_KEY, JSON.stringify(next))
    } catch {
      // ignore
    }
    // Sync 1k/4k/8k thresholds to legacy hearing state for tournament notes
    if (hz === 1000 || hz === 4000 || hz === 8000) {
      const updated = summarise(
        {
          L: { 1000: -56 + (next.left[1000] / 75) * 48, 4000: -56 + (next.left[4000] / 75) * 48, 8000: -56 + (next.left[8000] / 75) * 48 },
          R: { 1000: -56 + (next.right[1000] / 75) * 48, 4000: -56 + (next.right[4000] / 75) * 48, 8000: -56 + (next.right[8000] / 75) * 48 },
        },
        () => 0,
      )
      setHearingState(updated)
      saveHearing(updated)
    }
  }

  const playCurrent = (hz = activeHz, db = levelDb, targetEar = ear) => {
    stopRef.current?.()
    stopRef.current = playDiagnosticTone({ hz, dbHl: db, ear: targetEar })
  }

  const xOf = (i: number) => 55 + (i / (AUDIOGRAM_FREQS.length - 1)) * 610
  const yOf = (db: number) => 24 + (Math.max(0, Math.min(70, db)) / 70) * 155
  const leftPoints = AUDIOGRAM_FREQS.map((f, i) => `${xOf(i)},${yOf(profile.left[f])}`).join(' ')
  const rightPoints = AUDIOGRAM_FREQS.map((f, i) => `${xOf(i)},${yOf(profile.right[f])}`).join(' ')
  const summary = hearingNote(hearingState)

  return (
    <section className="ms-set-section">
      <div className="ms-cc-card">
        <div className="ms-cc-head">
          <Icon name="hearing" />
          <b className="grow">Hearing check</b>
          <button
            type="button"
            className="ms-btn text"
            onClick={() => {
              const fresh = defaultAudiogram()
              setProfile(fresh)
              setLevelDb(15)
              try { localStorage.removeItem(AUDIOGRAM_KEY) } catch { /* ignore */ }
            }}
          >
            Reset
          </button>
        </div>
        <p className="ms-tz-note tight">Comfortable volume first. Turn each tone down until you can only just hear it.</p>

        {/* Visual Personal Audiogram SVG */}
        <svg className="ms-audiogram-svg" viewBox="0 0 700 210" aria-label="Personal Audiogram Curve">
          {/* Threshold bands: Normal (0-20), Mild (20-40), Moderate (40-70) */}
          <rect x="45" y={yOf(0)} width="630" height={yOf(20) - yOf(0)} fill="rgba(16, 185, 129, 0.08)" />
          <rect x="45" y={yOf(20)} width="630" height={yOf(40) - yOf(20)} fill="rgba(245, 158, 11, 0.08)" />
          <rect x="45" y={yOf(40)} width="630" height={yOf(70) - yOf(40)} fill="rgba(239, 68, 68, 0.08)" />

          {[0, 10, 20, 30, 40, 50, 60, 70].map((db) => (
            <g key={db}>
              <line x1="45" x2="675" y1={yOf(db)} y2={yOf(db)} stroke="currentColor" strokeOpacity="0.12" />
              <text x="38" y={yOf(db) + 4} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.65">
                {db} dB
              </text>
            </g>
          ))}

          {AUDIOGRAM_FREQS.map((hz, i) => (
            <g key={hz}>
              <line x1={xOf(i)} x2={xOf(i)} y1="20" y2="182" stroke="currentColor" strokeOpacity={hz === activeHz ? 0.4 : 0.1} strokeDasharray={hz === activeHz ? '3 2' : undefined} />
              <text x={xOf(i)} y="198" textAnchor="middle" fontSize="10" fontWeight={hz === activeHz ? 700 : 400} fill="currentColor" opacity={hz === activeHz ? 1 : 0.7}>
                {hz >= 1000 ? `${hz / 1000}k` : hz}
              </text>
            </g>
          ))}

          {/* Left ear curve (Blue X) */}
          <polyline fill="none" stroke="#4fc3ff" strokeWidth="2.4" points={leftPoints} />
          {AUDIOGRAM_FREQS.map((hz, i) => {
            const cx = xOf(i)
            const cy = yOf(profile.left[hz])
            return (
              <g key={`L-${hz}`} style={{ cursor: 'pointer' }} onClick={() => { setEar('left'); selectFreq(hz, 'left') }}>
                <line x1={cx - 4.5} y1={cy - 4.5} x2={cx + 4.5} y2={cy + 4.5} stroke="#4fc3ff" strokeWidth="2.2" />
                <line x1={cx - 4.5} y1={cy + 4.5} x2={cx + 4.5} y2={cy - 4.5} stroke="#4fc3ff" strokeWidth="2.2" />
              </g>
            )
          })}

          {/* Right ear curve (Red/Coral O) */}
          <polyline fill="none" stroke="#ff5f6d" strokeWidth="2.4" points={rightPoints} />
          {AUDIOGRAM_FREQS.map((hz, i) => (
            <circle
              key={`R-${hz}`}
              cx={xOf(i)}
              cy={yOf(profile.right[hz])}
              r="4.5"
              fill="var(--page)"
              stroke="#ff5f6d"
              strokeWidth="2.2"
              style={{ cursor: 'pointer' }}
              onClick={() => { setEar('right'); selectFreq(hz, 'right') }}
            />
          ))}
        </svg>

        <div className="ms-hc-ears">
          <div className="ms-tz-seg ms-at-seg" role="radiogroup" aria-label="Ear">
            <button type="button" role="radio" aria-checked={ear === 'left'} className={ear === 'left' ? 'on' : ''} onClick={() => { setEar('left'); setLevelDb(profile.left[activeHz]) }}>✕ Left</button>
            <button type="button" role="radio" aria-checked={ear === 'right'} className={ear === 'right' ? 'on' : ''} onClick={() => { setEar('right'); setLevelDb(profile.right[activeHz]) }}>○ Right</button>
          </div>
        </div>

        <div className="ms-chips ms-hc-freqs">
          {AUDIOGRAM_FREQS.map((hz) => (
            <Chip key={hz} label={hz >= 1000 ? `${hz / 1000}k` : String(hz)} selected={activeHz === hz} onClick={() => selectFreq(hz)} />
          ))}
        </div>

        <div className="ms-hc-controls">
          <button type="button" className="ms-btn primary" onClick={() => playCurrent()}>
            <Icon name="volume_up" size={18} /> Play
          </button>
          <IconButton icon="remove" label="Quieter (−5 dB)" onClick={() => { const next = Math.max(0, levelDb - 5); updateThreshold(activeHz, ear, next); playCurrent(activeHz, next, ear) }} />
          <span className="ms-hc-level"><b>{levelDb}</b><small>dB HL</small></span>
          <IconButton icon="add" label="Louder (+5 dB)" onClick={() => { const next = Math.min(70, levelDb + 5); updateThreshold(activeHz, ear, next); playCurrent(activeHz, next, ear) }} />
          <button
            type="button"
            className="ms-btn tonal"
            onClick={() => {
              const idx = AUDIOGRAM_FREQS.indexOf(activeHz)
              if (idx < AUDIOGRAM_FREQS.length - 1) {
                const nextHz = AUDIOGRAM_FREQS[idx + 1]
                selectFreq(nextHz)
                playCurrent(nextHz, profile[ear][nextHz], ear)
              } else if (ear === 'left') {
                setEar('right')
                selectFreq(AUDIOGRAM_FREQS[0], 'right')
              }
            }}
          >
            Next <Icon name="arrow_forward" size={18} />
          </button>
        </div>

        {summary && <p className="ms-tz-note tight">{summary}</p>}
      </div>
    </section>
  )
}

const TRAINING_BANDS = [125, 250, 500, 1000, 2000, 4000, 8000] as const

/**
 * §73.A3 — Ear-Training / ABX Challenges:
 * 1. Frequency Band Boost/Cut Recognition
 * 2. Codec / Filter Blind ABX Test
 */
export function BlindAbxPage() {
  const [tab, setTab] = useState<'band' | 'abx'>('band')
  // Mode 1: Band Boost/Cut state
  const [targetBand, setTargetBand] = useState<number>(() => TRAINING_BANDS[Math.floor(Math.random() * TRAINING_BANDS.length)])
  const [targetSign, setTargetSign] = useState<1 | -1>(() => (Math.random() < 0.5 ? 1 : -1))
  const [guessedBand, setGuessedBand] = useState<number>(1000)
  const [guessedSign, setGuessedSign] = useState<1 | -1>(1)
  const [bandScore, setBandScore] = useState<{ hits: number; total: number; last: string | null }>({ hits: 0, total: 0, last: null })

  // Mode 2: Blind ABX state
  const [secretX, setSecretX] = useState<'A' | 'B'>(() => (Math.random() < 0.5 ? 'A' : 'B'))
  const [abxStats, setAbxStats] = useState<{ correct: number; trials: number; last: string | null }>({ correct: 0, trials: 0, last: null })
  const stopAudioRef = useRef<(() => void) | null>(null)

  useEffect(() => () => { stopAudioRef.current?.() }, [])

  const playBandSample = (withEq: boolean) => {
    stopAudioRef.current?.()
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    const sr = ctx.sampleRate
    const dur = 1.4
    const buf = ctx.createBuffer(2, Math.floor(sr * dur), sr)
    // Rich pink-ish harmonic chord + noise reference so every octave has energy
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch)
      let b0 = 0, b1 = 0, b2 = 0
      for (let i = 0; i < d.length; i++) {
        const t = i / sr
        const w = Math.random() * 2 - 1
        b0 = 0.997 * b0 + w * 0.03
        b1 = 0.98 * b1 + w * 0.06
        b2 = 0.92 * b2 + w * 0.1
        const chord =
          Math.sin(2 * Math.PI * 110 * t) * 0.08 +
          Math.sin(2 * Math.PI * 220 * t) * 0.07 +
          Math.sin(2 * Math.PI * 330 * t) * 0.05 +
          Math.sin(2 * Math.PI * 440 * t) * 0.05
        d[i] = (b0 + b1 + b2 + chord) * 0.28
      }
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    const eq = ctx.createBiquadFilter()
    eq.type = 'peaking'
    eq.frequency.value = targetBand
    eq.Q.value = 1.6
    eq.gain.value = withEq ? targetSign * 6 : 0
    src.connect(eq).connect(ctx.destination)
    src.start()
    const timer = window.setTimeout(() => void ctx.close().catch(() => {}), dur * 1000 + 80)
    stopAudioRef.current = () => {
      window.clearTimeout(timer)
      void ctx.close().catch(() => {})
    }
  }

  const submitBandGuess = () => {
    const exact = guessedBand === targetBand && guessedSign === targetSign
    const label = `${targetBand >= 1000 ? `${targetBand / 1000} kHz` : `${targetBand} Hz`} (${targetSign > 0 ? '+6 dB Boost' : '−6 dB Cut'})`
    setBandScore((s) => ({
      hits: s.hits + (exact ? 1 : 0),
      total: s.total + 1,
      last: exact ? `Correct! It was ${label}.` : `Actual was ${label}.`,
    }))
    setTargetBand(TRAINING_BANDS[Math.floor(Math.random() * TRAINING_BANDS.length)])
    setTargetSign(Math.random() < 0.5 ? 1 : -1)
  }

  const playAbxChoice = (which: 'A' | 'B' | 'X') => {
    stopAudioRef.current?.()
    const isDegraded = which === 'B' || (which === 'X' && secretX === 'B')
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new Ctx()
    const sr = ctx.sampleRate
    const dur = 1.5
    const buf = ctx.createBuffer(2, Math.floor(sr * dur), sr)
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch)
      for (let i = 0; i < d.length; i++) {
        const t = i / sr
        const hiHat = (Math.random() * 2 - 1) * Math.exp(-((t * 4) % 1) * 9) * 0.14
        const synth =
          Math.sin(2 * Math.PI * 220 * t) * 0.14 +
          Math.sin(2 * Math.PI * 440 * t) * 0.1 +
          Math.sin(2 * Math.PI * 6600 * t) * 0.04 +
          Math.sin(2 * Math.PI * 13500 * t) * 0.035
        let sample = hiHat + synth
        if (isDegraded) {
          // Simulate lossy quantization + brickwall lowpass
          sample = Math.round(sample * 128) / 128
        }
        d[i] = sample
      }
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = isDegraded ? 11500 : 22000
    src.connect(lp).connect(ctx.destination)
    src.start()
    const timer = window.setTimeout(() => void ctx.close().catch(() => {}), dur * 1000 + 80)
    stopAudioRef.current = () => {
      window.clearTimeout(timer)
      void ctx.close().catch(() => {})
    }
  }

  const guessAbx = (choice: 'A' | 'B') => {
    const right = choice === secretX
    setAbxStats((s) => ({
      correct: s.correct + (right ? 1 : 0),
      trials: s.trials + 1,
      last: right ? `Correct! X was ${secretX}.` : `Missed — X was ${secretX}.`,
    }))
    setSecretX(Math.random() < 0.5 ? 'A' : 'B')
  }

  const bandName = (hz: number) => (hz >= 1000 ? `${hz / 1000}k` : String(hz))
  return (
    <section className="ms-set-section">
      <div className="ms-tz-seg ms-at-seg ms-et-modes" role="tablist" aria-label="Challenge">
        <button type="button" role="tab" aria-selected={tab === 'band'} className={tab === 'band' ? 'on' : ''} onClick={() => setTab('band')}>
          <Icon name="equalizer" size={18} /> Name the band
        </button>
        <button type="button" role="tab" aria-selected={tab === 'abx'} className={tab === 'abx' ? 'on' : ''} onClick={() => setTab('abx')}>
          <Icon name="quiz" size={18} /> Blind ABX
        </button>
      </div>

      {tab === 'band' ? (
        <div className="ms-cc-card">
          <div className="ms-cc-head">
            <Icon name="equalizer" />
            <b className="grow">Which band moved?</b>
            <ScoreRing hits={bandScore.hits} total={bandScore.total} />
          </div>
          <p className="ms-tz-note tight">One band is boosted or cut by 6 dB. Compare, then name it.</p>
          <div className="ms-et-play">
            <button type="button" onClick={() => playBandSample(false)}><Icon name="volume_up" /><b>Flat</b></button>
            <button type="button" className="mystery" onClick={() => playBandSample(true)}><Icon name="help" /><b>Mystery</b></button>
          </div>
          <div className="ms-chips ms-hc-freqs">
            {TRAINING_BANDS.map((hz) => (
              <Chip key={hz} label={bandName(hz)} selected={guessedBand === hz} onClick={() => setGuessedBand(hz)} />
            ))}
          </div>
          <div className="ms-cc-actions">
            <div className="ms-tz-seg" role="radiogroup" aria-label="Boost or cut">
              <button type="button" role="radio" aria-checked={guessedSign === 1} className={guessedSign === 1 ? 'on' : ''} onClick={() => setGuessedSign(1)}>Boost</button>
              <button type="button" role="radio" aria-checked={guessedSign === -1} className={guessedSign === -1 ? 'on' : ''} onClick={() => setGuessedSign(-1)}>Cut</button>
            </div>
            <span className="grow" />
            <button type="button" className="ms-btn primary" onClick={submitBandGuess}>Answer</button>
          </div>
          {bandScore.last && <p className="ms-tz-note tight">{bandScore.last}</p>}
        </div>
      ) : (
        <div className="ms-cc-card">
          <div className="ms-cc-head">
            <Icon name="quiz" />
            <b className="grow">Is X the lossless one?</b>
            <ScoreRing hits={abxStats.correct} total={abxStats.trials} />
          </div>
          <p className="ms-tz-note tight">A is lossless, B is filtered and coarser, X is one of them.</p>
          <div className="ms-cc-ears ms-at-ears ms-et-abx">
            <button type="button" onClick={() => playAbxChoice('A')}>A</button>
            <button type="button" className="on" onClick={() => playAbxChoice('X')}>X</button>
            <button type="button" onClick={() => playAbxChoice('B')}>B</button>
          </div>
          <div className="ms-at-row">
            <button type="button" className="ms-btn tonal" onClick={() => guessAbx('A')}>X is A</button>
            <button type="button" className="ms-btn tonal" onClick={() => guessAbx('B')}>X is B</button>
          </div>
          {abxStats.last && <p className="ms-tz-note tight">{abxStats.last}</p>}
        </div>
      )}
    </section>
  )
}

/** A score as a ring that fills with the share right, the count inside. */
function ScoreRing({ hits, total }: { hits: number; total: number }) {
  const share = total ? hits / total : 0
  const c = 2 * Math.PI * 18
  return (
    <span className="ms-et-ring" aria-label={`${hits} of ${total} right`}>
      <svg viewBox="0 0 44 44">
        <circle cx="22" cy="22" r="18" />
        {hits > 0 && <circle cx="22" cy="22" r="18" className="fill" strokeDasharray={`${share * c} ${c}`} />}
      </svg>
      <b>{hits}/{total}</b>
    </span>
  )
}
