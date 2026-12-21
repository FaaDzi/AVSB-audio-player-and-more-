import type { Catalog, GraphTarget } from '../data/catalog'
import type { Category, SongFile, SongInfo } from '../songs/library'

/** A song in the gallery wheel (always one you have a file for). */
export interface GalleryItem extends SongInfo {
  file: SongFile
}

export type SortKey = 'artist' | 'title' | 'year' | 'genre' | 'speciality'

export interface GalleryFilter {
  query: string
  genre: string | null
  category: Category | 'any' | null
  artist: string | null
  favoritesOnly: boolean
  sort: SortKey
}


/** A song from your folder that isn't on our list (its id comes from the file name). */
export const isUserSong = (s: { id: string }) => s.id.startsWith('extra-')

export const DEFAULT_FILTER: GalleryFilter = {
  query: '',
  genre: null,
  category: null,
  artist: null,
  favoritesOnly: false,
  sort: 'artist',
}

/** Short speciality names for chips ("Bass", "Vocals", …). */
export const SPECIALITY_LABEL: Record<Category | 'any', string> = {
  bass: 'Bass',
  vocals: 'Vocals',
  treble: 'Treble',
  acoustic: 'Acoustic',
  stage: 'Soundstage',
  busy: 'Busy mix',
  any: 'Your file',
}

const norm = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()

function haystack(s: GalleryItem): string {
  return norm([s.artist, s.title, s.album, s.genre, s.from ?? '', SPECIALITY_LABEL[s.category], ...s.also.map((c) => SPECIALITY_LABEL[c]), s.year ?? ''].join(' '))
}

/**
 * osu!-style search: every space-separated word must appear somewhere (artist, title,
 * album, genre, speciality, year). Also understands `artist=`, `title=`, `genre=`,
 * `type=` (speciality), `album=` and `year=`/`year>`/`year<`.
 */
export function matchWords(s: GalleryItem, words: string[]): boolean {
  if (!words.length) return true
  const hay = haystack(s)
  return words.every((w) => {
    const m = /^(artist|title|genre|type|spec|album|year)([=<>])(.+)$/.exec(w)
    if (!m) return hay.includes(w)
    const [, key, op, val] = m
    if (key === 'year') {
      const y = s.year ?? NaN
      const v = Number(val)
      return op === '=' ? y === v : op === '>' ? y > v : y < v
    }
    const field =
      key === 'artist' ? s.artist
      : key === 'title' ? s.title
      : key === 'genre' ? s.genre
      : key === 'album' ? s.album
      : [SPECIALITY_LABEL[s.category], s.category, ...s.also].join(' ')
    return norm(field).includes(val)
  })
}

export function matchesQuery(s: GalleryItem, query: string): boolean {
  const words = norm(query).split(/\s+/).filter(Boolean)
  return matchWords(s, words)
}

export function filterSongs(items: GalleryItem[], f: GalleryFilter, favorites: Set<string>): GalleryItem[] {
  const words = norm(f.query).split(/\s+/).filter(Boolean)
  const filtered = items.filter(
    (s) =>
      (!f.genre || s.genre === f.genre) &&
      (!f.category || s.category === f.category || s.also.includes(f.category as Category)) &&
      (!f.artist || s.artist === f.artist) &&
      (!f.favoritesOnly || favorites.has(s.id)) &&
      (words.length === 0 || matchWords(s, words)),
  )

  const getKey = (s: GalleryItem): string | number =>
    f.sort === 'year' ? (s.year ?? 9999)
    : f.sort === 'title' ? norm(s.title)
    : f.sort === 'genre' ? s.genre
    : f.sort === 'speciality' ? s.category
    : norm(s.artist)

  // Precompute sort keys once (O(N) Schwartzian transform) to avoid thousands of norm() calls during sort
  const mapped = filtered.map((item) => ({
    item,
    key: getKey(item),
    titleNorm: f.sort === 'title' ? '' : norm(item.title),
  }))

  mapped.sort((a, b) => {
    if (a.key !== b.key) return a.key < b.key ? -1 : 1
    if (f.sort !== 'title') {
      if (a.titleNorm !== b.titleNorm) return a.titleNorm < b.titleNorm ? -1 : 1
    }
    return 0
  })

  return mapped.map((m) => m.item)
}

// ---- Gallery-only EQ (never touches the tournament) ----


export type TargetKind = 'iem' | 'headphone' | 'room'

/**
 * Custom EQ tiers (§54.2): Basic is the 10 graphic bands; Advanced is a parametric EQ of up to 10
 * filters (what FiiO, HiBy and most players take); Advanced+ up to 20 (Qudelix 5K, Equalizer APO).
 * Stored on the custom EQ as `tier` only for Advanced+; filters without it are Advanced.
 */
export type PeqTier = 'advanced' | 'advanced+'
export type EqTier = 'basic' | PeqTier
export const TIER_MAX_FILTERS: Record<PeqTier, number> = { advanced: 10, 'advanced+': 20 }

/** Which tier a custom EQ is in. */
export function tierOf(eq: { filters?: unknown[]; tier?: PeqTier }): EqTier {
  return !eq.filters ? 'basic' : eq.tier === 'advanced+' ? 'advanced+' : 'advanced'
}
/** A target the gallery can EQ to, in the in-ear frame every curve is stored in, and who it's meant for. */
export interface GalleryTarget extends GraphTarget {
  kind: TargetKind
}

/** The default target per kind: Harman's research targets (Harman OE 2018 is for open and closed backs alike). */
export const DEFAULT_TARGET: Record<TargetKind, string> = { iem: 'Harman in-ear 2019', headphone: 'Harman over-ear 2018', room: 'In-room −0.8 dB/oct' }

/**
 * In-ear targets as they are, plus the over-ear ones moved into the in-ear frame the headphone
 * curves use (data/catalog.ts: native = in-ear-frame + toNative), so EQ'ing a headphone to
 * "Harman over-ear 2018" corrects it to that curve exactly.
 */
export function galleryTargets(c: Pick<Catalog, 'targets' | 'headphones'>): GalleryTarget[] {
  const ie = c.targets.map((t) => ({ ...t, kind: 'iem' as const }))
  const hp = c.headphones
  if (!hp) return ie
  const names = new Set(ie.map((t) => t.name))
  return [
    ...ie,
    ...hp.targets
      .filter((t) => !names.has(t.name))
      .map((t) => ({ name: t.name, note: t.note, values: t.values.map((v, k) => v - hp.toNative[k]), kind: 'headphone' as const })),
  ]
}

/** The target "A target" opens on for this device: the last one picked for its kind, else that kind's default. */
export function startTarget(list: GalleryTarget[], kind: TargetKind, last: string | null): string {
  const ofKind = list.filter((t) => t.kind === kind)
  if (last && ofKind.some((t) => t.name === last)) return last
  return (ofKind.find((t) => t.name === DEFAULT_TARGET[kind]) ?? ofKind[0] ?? list[0])?.name ?? ''
}

/** A correction curve at `pct` % (linear in dB: 50 % is half the correction at every frequency). */
export function atStrength(curve: Float64Array, pct: number): Float64Array {
  if (pct >= 100) return curve
  const s = Math.max(0, pct) / 100
  return curve.map((v) => v * s)
}

/** EQ gains shifted down so nothing boosts above 0 dB, rounded to 0.1 dB (for export). */
export function headroomGains(gains: number[]): number[] {
  const peak = Math.max(0, ...gains)
  return gains.map((g) => Math.round((g - peak) * 10) / 10)
}

/** Equalizer APO parametric text for the custom EQ (preamp + one peaking filter per band). */
export function apoParametricText(freqs: number[], gains: number[], q = 1.41): string {
  const peak = Math.max(0, ...gains)
  return [
    `Preamp: ${(-peak).toFixed(1)} dB`,
    ...freqs.map((f, i) => `Filter ${i + 1}: ON PK Fc ${f} Hz Gain ${gains[i].toFixed(1)} dB Q ${q.toFixed(2)}`),
  ].join('\n')
}

// ---- Library scroll lock: keep playing current track while scrolling ----

export const SCROLL_LOCK_KEY = 'iem-song-scroll-lock-v1'

export function loadScrollLock(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    return s?.getItem(SCROLL_LOCK_KEY) === 'true'
  } catch {
    return false
  }
}

export function saveScrollLock(locked: boolean, storage?: Pick<Storage, 'setItem'>) {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
    s?.setItem(SCROLL_LOCK_KEY, String(locked))
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('iem-scroll-lock-changed', { detail: locked }))
    }
  } catch { /* ignore */ }
}

