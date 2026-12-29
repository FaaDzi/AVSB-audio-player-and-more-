// §139 A8/A9: keep a PC song on the phone for good. The original file goes to Music/AVSB (LinkPlugin.kt `download`), so
// the phone's library lists it as one of its own songs; its name, cover and lyrics are saved with it and work offline.
// One song at a time. Songs you like are fetched by themselves when that's switched on, on Wi-Fi only.
import { allowBulkNotifications, finishBulkProgress, onBulkStop, showBulkProgress } from '../platform'
import { rememberDownload } from './downloadPairs'
import { engineTracks, findMatchingLocalTrack } from './engine'
import { likeToo, isLiked, onLiked } from './favorites'
import { coverUrl, isPcTrack, type Track } from './library'
import { isOnline, onMobileData, onNetworkChange, phoneLink } from './linkClient'
import { onTracks, scan } from './localLibrary'
import { logLine } from './logs'
import { saveDetails } from './metadata'
import { savedOnlineLyrics, saveOnlineLyrics, searchOnline, setSongLyricsOffset, songLyricsOffset } from './onlineLyrics'
import { getSetting } from './settings/store'

type Say = (message: string) => void
interface Job { track: Track; auto: boolean }

/** Liked songs still to fetch, kept across restarts: they wait for Wi-Fi and the PC. */
const WAITING_KEY = 'shell.downloads.waiting'
const readWaiting = (): string[] => { try { return JSON.parse(localStorage.getItem(WAITING_KEY) ?? '[]') as string[] } catch { return [] } }
const setWaiting = (ids: string[]) => { try { localStorage.setItem(WAITING_KEY, JSON.stringify(ids)) } catch { /* full: asked again on the next like */ } }

const JOB = 'Downloading songs'
let queue: Job[] = []
let running = false
let stopped = false
let say: Say = () => {}

/** Fetched just now, not in the phone's list until the scan at the end. */
const fresh = new Set<string>()
/** Already on this phone, downloaded or not. */
export const onThisPhone = (t: Track) => !isPcTrack(t) || fresh.has(t.id) || Boolean(findMatchingLocalTrack(t))
/** The songs a Download button would fetch: the PC's that this phone doesn't have. Empty on the PC. */
export const downloadable = (tracks: Track[]) => (phoneLink?.download ? tracks.filter((t) => !t.missing && !onThisPhone(t)) : [])

const offline = () => Boolean(getSetting('offline_mode')) || !isOnline()
/** A liked song waits for Wi-Fi; one you asked for goes at once. */
export const canStart = (job: { auto: boolean }, net: { offline: boolean; mobile: boolean }) => !job.auto || (!net.offline && !net.mobile)

const asDataUrl = (blob: Blob) => new Promise<string>((done, fail) => {
  const r = new FileReader()
  r.onload = () => done(String(r.result))
  r.onerror = () => fail(r.error)
  r.readAsDataURL(blob)
})

/** What the list shows for the PC's song goes with the phone's copy, whose file may have no tags at all. */
async function carryOver(from: Track, id: string) {
  let cover: string | undefined
  try {
    const url = from.cover && coverUrl(from.cover)
    const r = url ? await fetch(url) : null
    const blob = r?.ok ? await r.blob() : null
    if (blob?.type.startsWith('image/')) cover = await asDataUrl(blob)
  } catch { /* the file's own cover is used */ }
  const { album, albumArtist, genre, date } = from
  await saveDetails(id, {
    values: Object.fromEntries(Object.entries({ album, albumArtist, genre, date }).filter(([, v]) => v)),
    from: {}, at: Date.now(), title: from.title, artist: from.artist, confirmedMatch: true,
    ...(cover ? { cover, replaceCover: true } : {}),
  })
  const lyrics = savedOnlineLyrics(from.id)
  if (lyrics) {
    saveOnlineLyrics(id, lyrics)
    setSongLyricsOffset(id, songLyricsOffset(from.id))
  } else await searchOnline({ ...from, id }).catch(() => {})
}

async function fetchOne(t: Track) {
  const { id } = await phoneLink!.download!({ id: t.id, name: `${t.artist} - ${t.title}.${t.format.toLowerCase()}` })
  fresh.add(t.id)
  rememberDownload(t.id, id)
  if (isLiked(t.id)) likeToo(id)
  // the song itself is safe by now: a failure here only costs its extras
  await carryOver(t, id).catch((e) => logLine('WARN', 'Library', `Details of the downloaded "${t.title}": ${String(e)}`))
}

async function work() {
  if (running) return
  running = true
  stopped = false
  let done = 0
  let asked = 0
  const failed: string[] = []
  try {
    for (;;) {
      const job = queue.find((j) => canStart(j, { offline: offline(), mobile: onMobileData() }))
      if (!job || stopped) break
      showBulkProgress(JOB, job.track.title, done, done + queue.length)
      try {
        if (!onThisPhone(job.track)) await fetchOne(job.track)
        done++
        if (!job.auto) asked++
        setWaiting(readWaiting().filter((id) => id !== job.track.id))
        logLine('INFO', 'Library', `Downloaded "${job.track.title}" to Music/AVSB`)
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        logLine('WARN', 'Library', `Download of "${job.track.title}": ${why}`)
        if (!job.auto) failed.push(why)
        // a liked song stays in the waiting list; the others would fail the same way, so all wait for the next chance
        else queue = queue.filter((j) => !j.auto)
      }
      queue = queue.filter((j) => j !== job)
    }
  } finally {
    running = false
    finishBulkProgress(JOB, asked > 1 ? `Downloaded ${asked} songs` : '')
    if (done) void scan().catch(() => {})
    if (failed.length) say(`Couldn't download ${failed.length === 1 ? 'a song' : `${failed.length} songs`}: ${failed[0]}`)
    else if (asked) say(`Downloaded ${asked === 1 ? 'the song' : `${asked} songs`} to Music/AVSB`)
  }
}

export function downloadSongs(tracks: Track[]) {
  if (offline()) return say('You\'re offline, so the PC can\'t be reached')
  const wanted = downloadable(tracks)
  const inLine = new Set(queue.filter((j) => !j.auto).map((j) => j.track.id))
  const add = wanted.filter((t) => !inLine.has(t.id))
  if (!add.length) return say(wanted.length ? 'Already downloading' : 'Already on this phone')
  const ids = new Set(add.map((t) => t.id))
  queue = [...queue.filter((j) => !ids.has(j.track.id)), ...add.map((track) => ({ track, auto: false }))]
  stopped = false // Stop, then a new song while the last one is still finishing
  const mb = Math.round(add.reduce((n, t) => n + (t.size || 0), 0) / 1048576)
  say(`Downloading ${add.length === 1 ? `"${add[0].title}"` : `${add.length} songs`} (${mb} MB)`)
  if (add.length > 1) void allowBulkNotifications()
  void work()
}

/** Puts the liked songs still waiting in line, when there's a chance to fetch them. */
function resume() {
  if (!getSetting('autocache') || !phoneLink?.download || !canStart({ auto: true }, { offline: offline(), mobile: onMobileData() })) return
  const byId = new Map(engineTracks().map((t) => [t.id, t]))
  const inLine = new Set(queue.map((j) => j.track.id))
  const add = readWaiting().flatMap((id) => { const t = byId.get(id); return t && !inLine.has(id) ? [t] : [] })
  if (!add.length) return
  queue.push(...add.map((track) => ({ track, auto: true })))
  stopped = false
  void work()
}

let started = false
/** Called once at start (phone only does anything). */
export function startDownloads(toast: Say) {
  say = toast
  if (started || !phoneLink?.download) return
  started = true
  onBulkStop(() => { stopped = true; queue = [] })
  onLiked((t, liked) => {
    if (!isPcTrack(t) || !getSetting('autocache')) return
    // un-liked before it was fetched: no longer wanted
    if (!liked) {
      setWaiting(readWaiting().filter((id) => id !== t.id))
      queue = queue.filter((j) => !(j.auto && j.track.id === t.id))
      return
    }
    if (onThisPhone(t)) return
    setWaiting([...new Set([...readWaiting(), t.id])])
    resume()
  })
  onNetworkChange(() => window.setTimeout(resume, 5000)) // the link to the PC needs a moment to come back
  // the PC's list arrived (linked again, app opened): try what's still waiting, at most once a minute
  let last = 0
  onTracks(() => { fresh.clear(); if (Date.now() - last > 60_000) { last = Date.now(); window.setTimeout(resume, 3000) } })
}

