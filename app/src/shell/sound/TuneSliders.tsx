import { useEffect, useState } from 'react'
import { Icon } from '../ui'
import { Slider } from '../PlayerBar'
import { DEFAULT_EARS, isBaseId } from '../../spatial/blend'
import { AVERAGE_HEAD_CM, clampHeadCm } from '../../spatial/headSize'
import { loadHrirIndex } from '../../spatial/hrir'
import { IMPORTED_ID } from '../../spatial/hrirStore'
import { updateSpatial } from '../../spatial/settings'
import type { SpatialSettings } from '../../spatial/types'

/** §134: the sound cards on the Immersion page: a clean base, how much of the real ears, how much room. */
export const SOUND_PRESETS = [
  { id: 'clean', label: 'Clean studio', note: 'Flat, natural tone', baseId: 'sadie-ku100', blendPct: 0, roomPct: 15 },
  { id: 'front', label: 'Out in front', note: 'Real ears, sound ahead', baseId: 'generic', blendPct: 50, roomPct: 30 },
  { id: 'room', label: 'Big room', note: 'Speakers across a room', baseId: 'generic', blendPct: 0, roomPct: 80 },
] as const

export const presetOf = (s: SpatialSettings) =>
  s.hrirId === IMPORTED_ID ? null : SOUND_PRESETS.find((p) => p.baseId === s.baseId && p.blendPct === s.blendPct && p.roomPct === s.roomPct) ?? null

export function applyPreset(p: (typeof SOUND_PRESETS)[number], s: SpatialSettings) {
  updateSpatial({ baseId: p.baseId, blendPct: p.blendPct, roomPct: p.roomPct, hrirId: s.hrirId === IMPORTED_ID ? DEFAULT_EARS : s.hrirId })
}

/** Another real-ear set than `current`, at random (the "random fitment" of §133's concept). */
export async function otherEars(current: string): Promise<string> {
  const ids = (await loadHrirIndex()).map((e) => e.id).filter((id) => !isBaseId(id) && id !== current)
  return ids[Math.floor(Math.random() * ids.length)] ?? current
}

const widthPct = (s: SpatialSettings) => Math.round(((s.headCm ?? AVERAGE_HEAD_CM) / AVERAGE_HEAD_CM) * 100)

/** §134: Clean ↔ 3D (with Try other ears), Room and Width, written straight to the settings (the stage follows). */
export function TuneSliders({ spatial }: { spatial: SpatialSettings }) {
  const [busy, setBusy] = useState(false)
  const [earsName, setEarsName] = useState('')
  useEffect(() => {
    let live = true
    void loadHrirIndex().then((ix) => live && setEarsName(ix.find((e) => e.id === spatial.hrirId)?.name.replace('HUTUBS ', '') ?? ''), () => {})
    return () => { live = false }
  }, [spatial.hrirId])
  const imported = spatial.hrirId === IMPORTED_ID
  const w = widthPct(spatial)
  return (
    <div className="ms-tune">
      {!imported && (
        <div className="ms-tune-row">
          <small>Clean ↔ 3D <b>{spatial.blendPct}%</b>{spatial.blendPct > 0 && earsName && <span className="muted"> · {earsName}</span>}</small>
          <div className="ms-tune-line">
            <Slider thick min={0} max={100} step={5} value={spatial.blendPct} label="Clean or 3D" onChange={(v) => updateSpatial({ blendPct: Math.round(v) })} />
            <button type="button" className="ms-iconbtn filled" aria-label="Try other ears" title="Try other ears" disabled={spatial.blendPct === 0 || busy}
              onClick={() => { setBusy(true); void otherEars(spatial.hrirId).then((id) => updateSpatial({ hrirId: id }), () => {}).finally(() => setBusy(false)) }}>
              <Icon name="shuffle" size={22} />
            </button>
          </div>
        </div>
      )}
      <div className="ms-tune-row">
        <small>Room <b>{spatial.roomPct}%</b></small>
        <Slider thick min={0} max={100} step={5} value={spatial.roomPct} label="Room" onChange={(v) => updateSpatial({ roomPct: Math.round(v) })} />
      </div>
      <div className="ms-tune-row">
        <small>Width <b>{w}%</b> <span className="muted">· {(spatial.headCm ?? AVERAGE_HEAD_CM).toFixed(1)} cm</span></small>
        <Slider thick min={85} max={115} step={1} value={w} label="Width"
          onChange={(v) => updateSpatial({ headCm: clampHeadCm((AVERAGE_HEAD_CM * Math.round(v)) / 100), headCmBy: 'you' })} />
      </div>
    </div>
  )
}
