// §129: where the HRTF test's sound should be, drawn: a wire sphere around a listener seen from behind, a dot at
// each place the question names, and a ring pulsing where the sound is while it plays. Our own drawing.
// §133: tappable for "where is it" (the nearest place on the ear-level ring), with the tap drawn as an open ring.
import { useEffect, useRef } from 'react'

type V3 = [number, number, number]

/** A place on the sphere for an azimuth (degrees, + = left) at ear level: x right, y up, z ahead. */
const at = (az: number, r = 1, y = 0): V3 => {
  const a = (az * Math.PI) / 180
  return [-Math.sin(a) * r, y, Math.cos(a) * r]
}

// the camera: straight behind the listener and above, looking where they look (§133: it sat to the right, which
// drew "in front" off to the right)
const EYE: V3 = [0, 1.3, -2.6]
const LOOK: V3 = [0, -0.1, 0.25]
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => {
  const l = Math.hypot(...a)
  return [a[0] / l, a[1] / l, a[2] / l]
}
const FWD = norm(sub(LOOK, EYE))
const RIGHT = norm(cross([0, 1, 0], FWD))
const UP = cross(FWD, RIGHT)

/** Screen point (x, y in units of the sphere's drawn radius) and depth from the camera. */
function project(p: V3): { x: number; y: number; d: number } {
  const v = sub(p, EYE)
  const d = dot(v, FWD)
  const f = 3.3 / d
  return { x: dot(v, RIGHT) * f, y: -dot(v, UP) * f, d }
}

const HEAD_D = project([0, 0, 0]).d

/** Where the sphere sits in a w × h canvas: its centre and drawn radius. */
const layout = (w: number, h: number) => ({ s: Math.min(w, h) * 0.42, cx: w / 2, cy: h * 0.5 })

export function SphereView({ dots, ring, size = 1, spots = [], tapped = null, onTap }: {
  /** The places the question names (azimuths). */
  dots: readonly number[]
  /** Where the sound is now while one plays, else null (no ring). */
  ring: number | null
  /** 1 = dots on the sphere; > 1 pushes them out (the "outside your head" question). */
  size?: number
  /** Places you can tap, drawn as faint open rings. */
  spots?: readonly number[]
  /** Your tap (azimuth), drawn as an open ring, or null. */
  tapped?: number | null
  /** Makes the sphere tappable: the azimuth (5° steps, + = left) of the ear-level place nearest the tap. */
  onTap?: (az: number) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const ringRef = useRef(ring)
  ringRef.current = ring

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const css = getComputedStyle(c)
    const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
    const accent = color('--accent', '#a4c9fe')
    const line = color('--outline', '#43474e')
    const faint = color('--text-faint', '#8d9199')
    const figure = color('--text-dim', '#c3c6cf')
    let raf = 0

    const draw = (now: number) => {
      const dpr = window.devicePixelRatio || 1
      const w = c.clientWidth
      const h = c.clientHeight
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
      }
      const g = c.getContext('2d')
      if (!g) return
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const { s, cx, cy } = layout(w, h)
      const px = (p: V3) => {
        const q = project(p)
        return { x: cx + q.x * s, y: cy + q.y * s, d: q.d }
      }
      const path = (pts: V3[], stroke: string, width: number) => {
        g.beginPath()
        pts.forEach((p, i) => {
          const q = px(p)
          if (i) g.lineTo(q.x, q.y)
          else g.moveTo(q.x, q.y)
        })
        g.strokeStyle = stroke
        g.lineWidth = width
        g.stroke()
      }

      // the wire sphere: latitudes and longitudes, the ear-level ring stronger
      for (let lat = -60; lat <= 60; lat += 30) {
        const y = Math.sin((lat * Math.PI) / 180)
        const r = Math.cos((lat * Math.PI) / 180)
        const pts = Array.from({ length: 73 }, (_, i) => at(i * 5, r, y))
        path(pts, lat === 0 ? faint : line, lat === 0 ? 1.5 : 1)
      }
      for (let lon = 0; lon < 180; lon += 30) {
        const pts = Array.from({ length: 73 }, (_, i) => {
          const t = (i * 5 * Math.PI) / 180
          const [x, , z] = at(lon, Math.cos(t))
          return [x, Math.sin(t), z] as V3
        })
        path(pts, line, 1)
      }

      const open = (az: number, stroke: string, width: number) => {
        const q = px(at(az, size))
        g.beginPath()
        g.arc(q.x, q.y, Math.max(9, s * 0.085), 0, Math.PI * 2)
        g.strokeStyle = stroke
        g.lineWidth = width
        g.stroke()
      }
      const marks = dots.map((az) => ({ az, ...px(at(az, size)) }))
      const now_ = ringRef.current
      const drawMark = (m: { x: number; y: number }) => {
        g.beginPath()
        g.arc(m.x, m.y, Math.max(7, s * 0.07), 0, Math.PI * 2)
        g.fillStyle = accent
        g.fill()
      }
      const drawRing = () => {
        if (now_ === null) return
        const q = px(at(now_, size))
        const k = (now % 1000) / 1000
        g.beginPath()
        g.arc(q.x, q.y, s * (0.1 + 0.16 * k), 0, Math.PI * 2)
        g.strokeStyle = accent
        g.globalAlpha = 1 - k
        g.lineWidth = 3
        g.stroke()
        g.globalAlpha = 1
      }
      // farther than the head: behind the figure
      marks.filter((m) => m.d > HEAD_D).forEach(drawMark)
      if (now_ !== null && px(at(now_, size)).d > HEAD_D) drawRing()

      // the listener from behind: shoulders, neck, head with headphones
      const head = px([0, 0, 0])
      const hr = s * 0.11
      g.fillStyle = figure
      g.beginPath()
      g.ellipse(head.x, head.y + hr * 2.6, hr * 2.1, hr * 1.4, 0, Math.PI, 0)
      g.fill()
      g.fillRect(head.x - hr * 0.45, head.y + hr * 0.6, hr * 0.9, hr * 0.9)
      g.beginPath()
      g.arc(head.x, head.y, hr, 0, Math.PI * 2)
      g.fill()
      g.strokeStyle = faint
      g.lineWidth = Math.max(2, hr * 0.22)
      g.beginPath()
      g.arc(head.x, head.y, hr * 1.12, Math.PI * 1.05, Math.PI * 1.95)
      g.stroke()

      // the tap places go over the figure, so the one behind isn't hidden by the shoulders
      spots.forEach((az) => open(az, faint, 1.5))
      marks.filter((m) => m.d <= HEAD_D).forEach(drawMark)
      if (tapped !== null) open(tapped, accent, 3)
      if (now_ !== null && px(at(now_, size)).d <= HEAD_D) drawRing()

      // §124: no frame loop at rest; only while a ring pulses
      if (ringRef.current !== null) raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [dots, ring === null, size, spots, tapped]) // eslint-disable-line react-hooks/exhaustive-deps

  const tap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current
    if (!c || !onTap) return
    const r = c.getBoundingClientRect()
    const { s, cx, cy } = layout(c.clientWidth, c.clientHeight)
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    let best = 0
    let bestD = Infinity
    for (let az = -175; az <= 180; az += 5) {
      const q = project(at(az, size))
      const d = Math.hypot(cx + q.x * s - x, cy + q.y * s - y)
      if (d < bestD) [best, bestD] = [az, d]
    }
    onTap(best)
  }

  return onTap ? (
    <canvas ref={canvas} className="sphere-view tappable" onPointerDown={tap} role="application" aria-label="Tap where you heard the sound" />
  ) : (
    <canvas ref={canvas} className="sphere-view" role="img" aria-label="Where the sound should be" />
  )
}
