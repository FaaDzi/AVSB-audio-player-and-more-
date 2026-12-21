import { describe, expect, it, vi } from 'vitest'

// the hooks run as plain functions: useEffect calls straight through
vi.mock('react', async (load) => ({ ...(await load<typeof import('react')>()), useEffect: (f: () => void) => { f() } }))
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) })
const writes: [string | null, boolean][] = []
vi.stubGlobal('window', Object.assign(globalThis, { musicHost: { apoWrite: async (text: string | null, resting: boolean) => { writes.push([text, resting]); return { ok: true } } } }))
const { useSystemEq, useSystemEqOwnPlayback } = await import('./systemEq')
const { setSetting } = await import('../settings/store')

describe('Equalizer APO on the PC (§136)', () => {
  it('is never touched while the setting is off, and rests only while AVSB plays', async () => {
    vi.useFakeTimers()
    useSystemEq(() => {})
    await vi.advanceTimersByTimeAsync(500)
    useSystemEqOwnPlayback(true)
    await vi.advanceTimersByTimeAsync(500)
    useSystemEqOwnPlayback(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(writes).toEqual([])

    setSetting('systemeq', true)
    await vi.advanceTimersByTimeAsync(500)
    useSystemEqOwnPlayback(true)
    await vi.advanceTimersByTimeAsync(10)
    // a song change: stopped for a moment, so nothing is written
    useSystemEqOwnPlayback(false)
    await vi.advanceTimersByTimeAsync(100)
    useSystemEqOwnPlayback(true)
    await vi.advanceTimersByTimeAsync(500)
    useSystemEqOwnPlayback(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(writes.map((w) => w[1])).toEqual([false, true, false])
    expect(writes.every((w) => w[0]?.startsWith('Preamp:'))).toBe(true)
    vi.useRealTimers()
  })
})
