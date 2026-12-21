import { afterEach, describe, expect, it, vi } from 'vitest'
import { addProfile, DEFAULT_SPATIAL, deleteProfile, loadSpatial, onSpatialChange, renameProfile, sanitizeSpatial, saveSpatial, switchProfile, updateSpatial } from './settings'

describe('spatial settings', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('defaults to off with the generic HRIR and no head tracking', () => {
    expect(DEFAULT_SPATIAL).toEqual({ mode: 'off', immersionStyle: 'speakers', hrirId: 'hutubs-14', baseId: 'generic', blendPct: 0, roomPct: 0, headTracking: 'off', headCm: null, headCmBy: null, xfAmount: 100, xfAngle: 30, xfCutHz: 700, earPct: 100, frontFollows: true, modeBeforeTracking: null, hrtfPicked: false, profiles: [{ id: 'you', name: 'You', hrirId: 'hutubs-14', baseId: 'generic', blendPct: 0, headCm: null, picked: false }], activeProfile: 'you' })
    expect(sanitizeSpatial(null)).toEqual(DEFAULT_SPATIAL)
  })
  it('keeps the crossfeed cutoff and ear correction % in range (§113 check)', () => {
    expect(sanitizeSpatial({ xfCutHz: 900, earPct: 60 })).toMatchObject({ xfCutHz: 900, earPct: 60 })
    expect(sanitizeSpatial({ xfCutHz: 5000, earPct: -3 })).toMatchObject({ xfCutHz: 1400, earPct: 0 })
  })
  it('keeps earbuds head tracking, 360 mode and front-follows across a restart (section 104)', () => {
    expect(sanitizeSpatial({ mode: '360', headTracking: 'earbuds', frontFollows: false })).toMatchObject({ mode: '360', headTracking: 'earbuds', frontFollows: false })
    // the mode from before tracking is kept while sensor tracking is on
    expect(sanitizeSpatial({ mode: 'speakers', headTracking: 'earbuds', modeBeforeTracking: 'crossfeed' })).toMatchObject({ mode: 'speakers', modeBeforeTracking: 'crossfeed' })
    // §128: camera / rough estimation were removed: tracking goes off and the mode from before comes back
    expect(sanitizeSpatial({ mode: 'speakers', headTracking: 'rough', modeBeforeTracking: 'crossfeed' })).toMatchObject({ mode: 'crossfeed', headTracking: 'off', modeBeforeTracking: null })
    expect(sanitizeSpatial({ mode: '360', headTracking: 'phone-camera' })).toMatchObject({ mode: '360', headTracking: 'off' })
    expect(sanitizeSpatial({ modeBeforeTracking: 'loud' }).modeBeforeTracking).toBeNull()
  })
  it('drops unknown values from an old or edited save', () => {
    expect(sanitizeSpatial({ mode: 'surround', hrirId: '', headTracking: 'bluetooth' })).toEqual(DEFAULT_SPATIAL)
    expect(sanitizeSpatial({ mode: 'speakers', hrirId: 'sonicom-p0002' })).toEqual({ ...DEFAULT_SPATIAL, mode: 'speakers', hrirId: 'sonicom-p0002', blendPct: 100, hrtfPicked: true, profiles: [{ id: 'you', name: 'You', hrirId: 'sonicom-p0002', baseId: 'generic', blendPct: 100, headCm: null, picked: true }] })
    expect(sanitizeSpatial({ mode: 'deep' }).mode).toBe('deep')
    // §128: the generic set counts as chosen only once someone said so
    expect(sanitizeSpatial({ hrirId: 'generic' }).hrtfPicked).toBe(false)
    expect(sanitizeSpatial({ hrirId: 'generic', hrtfPicked: true }).hrtfPicked).toBe(true)
  })
  it('§134: an older save keeps its sound: Living Room becomes Narrow with all the room, a set becomes ears at 100 %', () => {
    expect(sanitizeSpatial({ mode: 'room', hrirId: 'generic' })).toMatchObject({ mode: 'speakers', roomPct: 100, baseId: 'generic', blendPct: 0 })
    expect(sanitizeSpatial({ mode: 'deep', hrirId: 'hutubs-7' })).toMatchObject({ mode: 'deep', roomPct: 0, hrirId: 'hutubs-7', baseId: 'generic', blendPct: 100 })
    expect(sanitizeSpatial({ mode: '360', modeBeforeTracking: 'room' })).toMatchObject({ modeBeforeTracking: 'speakers', roomPct: 100 })
    expect(sanitizeSpatial({ hrirId: 'sadie-ku100' })).toMatchObject({ baseId: 'sadie-ku100', blendPct: 0 })
    expect(sanitizeSpatial({ hrirId: 'hutubs-7', baseId: 'sadie-ku100', blendPct: 140, roomPct: 30 })).toMatchObject({ baseId: 'sadie-ku100', blendPct: 100, roomPct: 30 })
  })
  it('keeps the Immersion style and sound while Immersion is off', () => {
    const store = new Map<string, string>([['spatial-v1', JSON.stringify({ mode: 'deep', roomPct: 40, blendPct: 50 })]])
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
    updateSpatial({ mode: 'off' })
    expect(loadSpatial()).toMatchObject({ mode: 'off', immersionStyle: 'deep', roomPct: 40, blendPct: 50 })
    expect(sanitizeSpatial({ immersionStyle: 'loud' }).immersionStyle).toBe('speakers')
  })
  it('keeps a head width within range, and who set it only with a width', () => {
    expect(sanitizeSpatial({ headCm: 30, headCmBy: 'camera' })).toMatchObject({ headCm: 18, headCmBy: 'camera' })
    expect(sanitizeSpatial({ headCm: 'big', headCmBy: 'you' })).toMatchObject({ headCm: null, headCmBy: null })
  })
  it('falls back to the defaults when storage is missing or broken', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{not json', setItem: () => {} })
    expect(loadSpatial()).toEqual(DEFAULT_SPATIAL)
  })
  it('saves and tells subscribers', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
    const seen: string[] = []
    const off = onSpatialChange((s) => seen.push(s.mode))
    saveSpatial({ ...DEFAULT_SPATIAL, mode: 'crossfeed' })
    off()
    saveSpatial({ ...DEFAULT_SPATIAL, mode: 'deep' })
    expect(seen).toEqual(['crossfeed'])
    expect(loadSpatial().mode).toBe('deep')
  })
  it("keeps each listener's head in a profile and switches between them (§129)", () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
    // a save from before profiles: today's head becomes "You"
    store.set('spatial-v1', JSON.stringify({ hrirId: 'hutubs-14', headCm: 16 }))
    expect(loadSpatial().profiles).toEqual([{ id: 'you', name: 'You', hrirId: 'hutubs-14', baseId: 'generic', blendPct: 100, headCm: 16, picked: true }])
    // a new listener starts generic and not chosen, and is the one playing
    const id = addProfile('  Partner  ')!
    expect(loadSpatial()).toMatchObject({ activeProfile: id, baseId: 'generic', blendPct: 0, headCm: null, hrtfPicked: false })
    updateSpatial({ hrirId: 'hutubs-26', blendPct: 60, hrtfPicked: true, headCm: 14.5 })
    expect(loadSpatial().profiles[1]).toEqual({ id, name: 'Partner', hrirId: 'hutubs-26', baseId: 'generic', blendPct: 60, headCm: 14.5, picked: true })
    // back to You: your own set and head width again, Partner's kept
    switchProfile('you')
    expect(loadSpatial()).toMatchObject({ activeProfile: 'you', hrirId: 'hutubs-14', headCm: 16, hrtfPicked: true })
    renameProfile(id, 'Sam')
    expect(loadSpatial().profiles[1].name).toBe('Sam')
    renameProfile(id, '   ')
    expect(loadSpatial().profiles[1].name).toBe('Sam')
    // deleting the one playing falls back to the first left; the last one can't go
    switchProfile(id)
    deleteProfile(id)
    expect(loadSpatial()).toMatchObject({ activeProfile: 'you', hrirId: 'hutubs-14' })
    deleteProfile('you')
    expect(loadSpatial().profiles).toHaveLength(1)
    expect(addProfile('   ')).toBeNull()
  })
  it('drops broken profiles and points at one that exists', () => {
    const s = sanitizeSpatial({ profiles: [{ id: 'a', name: '' }, { id: 'b', name: 'Bo', hrirId: 'x', headCm: 99 }, { id: 'b', name: 'Dup' }], activeProfile: 'gone' })
    expect(s.profiles).toEqual([{ id: 'b', name: 'Bo', hrirId: 'hutubs-14', baseId: 'generic', blendPct: 0, headCm: null, picked: false }])
    expect(s.activeProfile).toBe('b')
  })
})
