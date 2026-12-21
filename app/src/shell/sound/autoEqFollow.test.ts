import { describe, expect, it } from 'vitest'
import { EQ_DEFAULT, type EqState } from '../eqState'
import { DEFAULT_SPATIAL } from '../../spatial/settings'
import { otherAppsHrir, untouched, type AppliedAutoEq } from './autoEqFollow'

const filters = [{ kind: 'peaking' as const, fc: 3000, gain: -2, q: 1.4 }]
const last: AppliedAutoEq = { device: 'az09', hrirId: 'generic', filters, preamp: -3 }
const eq: EqState = { ...EQ_DEFAULT, on: true, mode: 'advanced+', preset: 'Custom EQ 1 (Autosaved)', filters, preamp: -3 }

describe('AutoEQ follows the HRTF only while untouched (§110)', () => {
  it('is untouched right after AutoEQ', () => expect(untouched(last, eq, 'az09')).toBe(true))
  it('an edited filter makes it yours', () => expect(untouched(last, { ...eq, filters: [{ ...filters[0], gain: -1 }] }, 'az09')).toBe(false))
  it('a changed preamp, a preset, EQ off or other gear too', () => {
    expect(untouched(last, { ...eq, preamp: -2 }, 'az09')).toBe(false)
    expect(untouched(last, { ...eq, preset: 'Mine' }, 'az09')).toBe(false)
    expect(untouched(last, { ...eq, on: false }, 'az09')).toBe(false)
    expect(untouched(last, eq, 'other')).toBe(false)
    expect(untouched(null, eq, 'az09')).toBe(false)
  })
})

describe('EQ in other apps while Immersion is on (§136)', () => {
  const deep = { ...DEFAULT_SPATIAL, mode: 'deep' as const, baseId: 'generic', blendPct: 0 }
  const flat = { ...last, hrirId: '' } // what AVSB redoes the AutoEQ as when Immersion goes on
  it('other apps get the HRTF tilt that Immersion took out of an untouched AutoEQ', () =>
    expect(otherAppsHrir(flat, eq, 'az09', deep, true)).toBe('generic'))
  it('the same EQ as AVSB with Immersion off, or while it still has the tilt', () => {
    expect(otherAppsHrir(last, eq, 'az09', { ...deep, mode: 'off' }, true)).toBeNull()
    expect(otherAppsHrir(last, eq, 'az09', deep, true)).toBeNull()
  })
  it('your own EQ, EQ off, or a target without the HRTF goes out unchanged', () => {
    expect(otherAppsHrir(flat, { ...eq, preset: 'Mine' }, 'az09', deep, true)).toBeNull()
    expect(otherAppsHrir(flat, { ...eq, on: false }, 'az09', deep, true)).toBeNull()
    expect(otherAppsHrir(flat, eq, 'az09', deep, false)).toBeNull()
  })
})
