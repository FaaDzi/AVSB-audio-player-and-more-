import { isAdaptiveLowDataActive, noteLinkCheck } from '../engine'
import { useEffect, useRef, useState } from 'react'
import { Dialog, Icon, IconButton } from '../ui'
import { Slider } from '../PlayerBar'
import { cacheRange } from '../downloads'
import { downloadPairs } from '../downloadPairs'
import { isPcTrack, sizeLabel, useLibrary, type Track } from '../library'
import { useDeleteSong } from '../pages/TrackMenu'
import { useShell } from '../context'
import { logLine } from '../logs'
import { isOnline, onMobileData, phoneLink, type PhoneLinkStatus, type SongCache } from '../linkClient'
import { host } from '../host'
import { getSetting, setSetting, useSettings } from './store'

interface SpeedResult {
  latencyMs: number
  speedMbps: number
  tier: 'excellent' | 'good' | 'fair' | 'very_low' | 'offline'
  path: string
}

const gb = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} GB`

/** §88 C / §141: the PC's songs on this phone. A list to look through and delete from, and how much the streamed ones may take. */
export function SongCacheRows() {
  const tracks = useLibrary()
  const deleteSong = useDeleteSong()
  const [info, setInfo] = useState<SongCache | null>(null)
  const [open, setOpen] = useState(false)
  const [sure, setSure] = useState(false)
  const [picked, setPicked] = useState<number | null>(null)
  const pickedNow = useRef<number | null>(null)
  // `picked` goes once the phone has answered, so the slider ends on the limit that was really saved
  const refresh = () => { void phoneLink?.songCache?.().then((i) => { setInfo(i); setPicked(null) }).catch(() => {}) }
  useEffect(refresh, [])

  const copies = new Set(Object.values(downloadPairs()))
  const downloads = tracks.filter((t) => copies.has(t.id))
  const streamed = info?.items ?? []
  // a streamed song may also be on the phone: the list then shows the phone's copy, with the PC's id in pcTwin
  const byPcId = new Map(tracks.flatMap((t) => (isPcTrack(t) ? [[t.path.slice(3), t]] : t.pcTwin ? [[t.pcTwin.replace(/^pc_/, ''), t]] : []) as [string, Track][]))
  const { max, step } = cacheRange(info?.free ?? 0, info?.bytes ?? 0)
  const limit = Math.min(max, picked ?? (info ? info.limit / 1024 ** 3 : 1))
  const commit = () => {
    const now = pickedNow.current
    if (now === null) return
    pickedNow.current = null
    void phoneLink?.setSongCacheLimit?.({ bytes: now * 1024 ** 3 }).catch((e) => logLine('WARN', 'Library', `Space for streamed songs: ${String(e)}`)).then(refresh)
  }
  const row = (key: string, title: string, sub: (string | undefined)[], onDelete: () => void) => (
    <div className="ms-list-row" key={key}>
      <span className="grow">{title}<small>{sub.filter(Boolean).join(' · ')}</small></span>
      <IconButton icon="delete" label={`Delete ${title}`} onClick={onDelete} />
    </div>
  )
  const count = downloads.length + streamed.length
  return (
    <>
      <button type="button" className="ms-set-row clickable" onClick={() => { refresh(); setOpen(true) }}>
        <Icon name="sd_storage" />
        <span className="grow ms-set-text">
          Songs from the PC<small>Downloaded, or kept after streaming</small>
          <small>{info ? `${count} ${count === 1 ? 'song' : 'songs'} · ${sizeLabel(info.bytes + downloads.reduce((n, t) => n + t.size, 0))}` : '…'}</small>
        </span>
        <Icon name="chevron_right" size={20} />
      </button>
      {info && (
        <div className="ms-set-row column tone">
          <div className="ms-set-line">
            <Icon name="tune" />
            <span className="grow ms-set-text">
              Space for streamed songs<small>{sizeLabel(info.bytes)} used, oldest out first</small>
              <small>This phone: {sizeLabel(info.free)} free of {sizeLabel(info.total)}. 1.5 GB always stays free</small>
            </span>
            <span className="ms-value">{max ? gb(limit) : 'Phone full'}</span>
          </div>
          {max > step && (
            <div onPointerUp={commit} onPointerCancel={commit} onKeyUp={commit}>
              <Slider thick label="Space for streamed songs in GB" min={step} max={max} step={step} value={limit} onChange={(v) => { pickedNow.current = v; setPicked(v) }} />
            </div>
          )}
        </div>
      )}
      {open && (
        <Dialog
          title="Songs from the PC"
          onClose={() => { setOpen(false); setSure(false) }}
          footer={streamed.length > 0 && (sure
            ? <><button type="button" className="ms-btn text" onClick={() => setSure(false)}>Cancel</button><button type="button" className="ms-btn danger" onClick={() => { setSure(false); void phoneLink?.clearSongCache?.().then(refresh) }}>Clear {streamed.length}</button></>
            : <button type="button" className="ms-btn text" onClick={() => setSure(true)}>Clear streamed songs</button>)}
        >
          {!count && <p className="ms-settings-none">No songs from the PC on this phone.</p>}
          {downloads.length > 0 && <h3 className="ms-dl-head">Downloaded</h3>}
          {downloads.map((t) => row(t.id, t.title, [t.artist, t.format.toUpperCase(), sizeLabel(t.size)], () => { void deleteSong(t).then(refresh) }))}
          {streamed.length > 0 && <h3 className="ms-dl-head">Kept from streaming</h3>}
          {streamed.map((s) => {
            const t = byPcId.get(s.id)
            return row(`${s.id}${s.lowData}`, t?.title ?? 'A song no longer in the library', [t?.artist, s.lowData ? 'Low Data' : t?.format.toUpperCase(), sizeLabel(s.bytes)],
              () => { void phoneLink?.dropCachedSong?.({ id: s.id, lowData: s.lowData }).then(refresh) })
          })}
        </Dialog>
      )}
    </>
  )
}

export function DataNetworkSection() {
  const { showToast } = useShell()
  useSettings()
  const offlineMode = Boolean(getSetting('offline_mode')) || !isOnline()
  const autoWeak = getSetting('auto_lowdata_on_weak') !== false

  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<SpeedResult | null>(null)
  const [airplaneActive, setAirplaneActive] = useState(false)

  // Listen to browser / Android offline events to auto-detect airplane / network cut
  useEffect(() => {
    const handleOffline = () => {
      setAirplaneActive(true)
      if (!getSetting('offline_mode')) {
        setSetting('offline_mode', true)
        showToast('No network, so Offline Mode is on')
      }
    }
    const handleOnline = () => {
      setAirplaneActive(false)
    }

    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)

    // Check Android native airplane mode if available
    phoneLink?.isAirplaneMode?.().then((r) => {
      if (r?.airplaneMode) {
        setAirplaneActive(true)
        if (!getSetting('offline_mode')) {
          setSetting('offline_mode', true)
        }
      }
    }).catch(() => {})

    return () => {
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [showToast])

  const runConnectionTest = async () => {
    if (offlineMode || airplaneActive) {
      showToast('Offline Mode is on. Turn it off to test the connection')
      return
    }

    setTesting(true)
    const t0 = performance.now()
    const wasAutoLow = isAdaptiveLowDataActive()

    try {
      if (phoneLink) {
        let res: PhoneLinkStatus & { speedMbps?: number | null; latencyMs?: number | null; airplaneMode?: boolean }
        if (typeof phoneLink.testSpeed === 'function') {
          res = await phoneLink.testSpeed()
        } else if (typeof phoneLink.ping === 'function') {
          res = await phoneLink.ping()
        } else {
          res = await phoneLink.status()
        }

        if (res.airplaneMode) {
          setAirplaneActive(true)
          setSetting('offline_mode', true)
          showToast('Offline Mode is on. Turn it off to test the connection')
          setTesting(false)
          return
        }

        if (!res.connected) {
          showToast('PC is currently disconnected or asleep')
          setResult({ latencyMs: 0, speedMbps: 0, tier: 'offline', path: '' })
          setTesting(false)
          return
        }

        const latency = res.latencyMs ?? Math.max(1, Math.round(performance.now() - t0))
        const speed = typeof res.speedMbps === 'number' ? res.speedMbps : 0
        const path =
          res.transport === 'lan-http'
            ? 'Direct Wi-Fi (HTTP)'
            : res.transport === 'iroh-direct'
              ? 'Direct P2P (QUIC)'
              : res.transport === 'iroh-relayed'
                ? 'Relayed (QUIC)'
                : res.path === 'direct'
                  ? 'Direct Wi-Fi'
                  : 'Relayed'

        let tier: SpeedResult['tier'] = 'good'
        if (speed <= 0) tier = 'very_low'
        else if (latency < 80 && speed >= 15) tier = 'excellent'
        else if (latency < 180 && speed >= 5) tier = 'good'
        else if (latency < 300 && speed >= 1.5) tier = 'fair'
        else tier = 'very_low'

        const r: SpeedResult = { latencyMs: latency, speedMbps: speed, tier, path }
        setResult(r)
        // §115 E: a passed check brings Auto back to lossless and trusts the link for a while
        if (noteLinkCheck(speed, latency) && wasAutoLow) showToast('Connection is good: lossless again')

        if (tier === 'very_low') {
          if (autoWeak) {
            setSetting('stream_quality', 'Low Data (~128 kbps)')
            showToast(`Slow connection (${speed} Mbps), so Low Data is on`)
          } else {
            showToast(`Slow connection (${speed} Mbps). Low Data would play more smoothly`)
          }
        } else {
          showToast(`${speed} Mbps, ${latency} ms (${path})`)
        }
      } else {
        // Desktop / Browser environment test: measure actual IPC / local host responsiveness rather than fabricating Mbps
        const link = host()?.link
        const status = link ? await link.status() : null
        const res = await fetch('/shell-host/library', { cache: 'no-store' }).catch(() => null)
        const bytes = res ? (await res.arrayBuffer()).byteLength : 0
        const latency = Math.max(1, Math.round(performance.now() - t0))
        const speed = bytes > 0 ? Math.round(((bytes * 8) / (latency / 1000) / 1_000_000) * 10) / 10 : 0
        const r: SpeedResult = {
          latencyMs: latency,
          speedMbps: speed,
          tier: latency < 200 ? 'excellent' : 'good',
          path: status?.lanPort ? `LAN Port ${status.lanPort}` : status?.online ? 'Streaming Host Online' : 'Local Host',
        }
        setResult(r)
        showToast(`This PC answers in ${latency} ms`)
      }
    } catch (e) {
      showToast(`Connection test failed: ${String((e as Error)?.message ?? e)}`)
    } finally {
      setTesting(false)
    }
  }

  const tierBadge = () => {
    if (offlineMode || airplaneActive) {
      return (
        <span className="ms-status-pill offline" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(255,255,255,0.08)', color: 'var(--text-dim)', fontSize: 13 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#888' }} />
          Offline Mode Active
        </span>
      )
    }
    if (!result) {
      return (
        <span className="ms-status-pill ready" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(255,255,255,0.08)', color: 'var(--text-dim)', fontSize: 13 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#4caf50' }} />
          Ready to Test
        </span>
      )
    }
    switch (result.tier) {
      case 'excellent':
        return (
          <span className="ms-status-pill excellent" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(76,175,80,0.15)', color: '#4caf50', fontSize: 13, fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#4caf50' }} />
            🟢 Excellent ({result.path} · {result.speedMbps} Mbps · {result.latencyMs} ms)
          </span>
        )
      case 'good':
        return (
          <span className="ms-status-pill good" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(76,175,80,0.15)', color: '#4caf50', fontSize: 13, fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#4caf50' }} />
            🟢 Good ({result.path} · {result.speedMbps} Mbps · {result.latencyMs} ms)
          </span>
        )
      case 'fair':
        return (
          <span className="ms-status-pill fair" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(255,193,7,0.15)', color: '#ffb300', fontSize: 13, fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ffb300' }} />
            🟡 Fair ({result.path} · {result.speedMbps} Mbps · {result.latencyMs} ms)
          </span>
        )
      case 'very_low':
        return (
          <span className="ms-status-pill low" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(244,67,54,0.15)', color: '#f44336', fontSize: 13, fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#f44336' }} />
            🔴 Very Low ({result.path} · {result.speedMbps} Mbps · {result.latencyMs} ms)
          </span>
        )
      default:
        return (
          <span className="ms-status-pill offline" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 999, background: 'rgba(255,255,255,0.08)', color: 'var(--text-dim)', fontSize: 13 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#888' }} />
            ⚪ PC Disconnected / Sleeping
          </span>
        )
    }
  }

  return (
    <div className="ms-set-card" style={{ marginTop: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="speed" size={22} />
          <div>
            <b style={{ fontSize: 14 }}>Connection Speed & Signal Test</b>
            <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
              Check link throughput and PC connection stability
            </div>
          </div>
        </div>
        {tierBadge()}
      </div>

      {offlineMode && (
        <div style={{ padding: '8px 12px', borderRadius: 'var(--radius-thumb)', background: 'rgba(255, 152, 0, 0.1)', color: '#ffa726', fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Icon name="info" size={16} />
          <span>Offline mode is active. Streaming quality settings are locked to local-only playback.</span>
        </div>
      )}

      <button
        type="button"
        className="ms-btn tonal"
        disabled={testing}
        onClick={runConnectionTest}
        style={{ width: '100%', height: 40, borderRadius: 'var(--radius-cover)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontWeight: 600 }}
      >
        <span className={testing ? 'rotating' : ''} style={{ display: 'inline-flex' }}>
          <Icon name={testing ? 'sync' : 'network_check'} size={18} />
        </span>
        {testing ? 'Testing connection…' : 'Test Connection'}
      </button>
      <InternetSpeed />
    </div>
  )
}

/**
 * §115 E: this device's own internet speed (Cloudflare's public speed test files), for information. It isn't what
 * decides lossless from the PC: that's the PC link above. ~10 MB on Wi-Fi, ~3 MB on mobile data.
 */
function InternetSpeed() {
  const [busy, setBusy] = useState(false)
  const [got, setGot] = useState<{ mbps: number; ms: number } | null | 'failed'>(null)
  const run = async () => {
    setBusy(true)
    try {
      const base = 'https://speed.cloudflare.com/__down?bytes='
      const p0 = performance.now()
      await (await fetch(`${base}0`, { cache: 'no-store' })).arrayBuffer()
      const ms = performance.now() - p0
      const bytes = onMobileData() ? 3_000_000 : 10_000_000
      const r = await fetch(`${base}${bytes}`, { cache: 'no-store' })
      const t0 = performance.now()
      const n = (await r.arrayBuffer()).byteLength
      setGot({ mbps: (n * 8) / ((performance.now() - t0) / 1000) / 1e6, ms })
    } catch {
      setGot('failed')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" className="ms-btn text" disabled={busy} onClick={() => { void run() }} style={{ width: '100%', height: 40, borderRadius: 'var(--radius-cover)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <Icon name={busy ? 'sync' : 'public'} size={18} />
      {busy ? 'Testing internet…' : got === 'failed' ? "Internet test didn't finish" : got ? `Internet: ${got.mbps.toFixed(1)} Mbps · ${Math.round(got.ms)} ms` : 'Test internet speed'}
    </button>
  )
}
