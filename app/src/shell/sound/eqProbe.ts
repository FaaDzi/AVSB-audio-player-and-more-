// TEMP §128 R1.1: the EQ-in-other-apps measurement run (EqProbePlugin.kt). Reads probe/plan.json from the app's own
// files folder, records each test file played the way another app gets it (EQ off / on / on without the preamp cut,
// plus a +10 dB check band), then the same songs through AVSB itself. Stops the capture when done, whatever happens.
// Remove before 1.1.6 stable.
import { registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import type { Track } from '../library'
import { getEq } from '../eqState'
import { logLine } from '../logs'
import { getSetting, setSetting } from '../settings/store'
import { TWELFTH_OCTAVES as THIRD_OCTAVES, systemEqCurve } from './systemEq'

interface Take { path: string; eq?: boolean; freqs?: number[]; gains?: number[]; preamp?: number; ms?: number; meter?: boolean }
interface Reading { rmsDb: number; peakDb: number; rate: number; frames: number; power: number[] }
interface Probe {
  prepare(): Promise<void>
  prepareMeter(): Promise<void>
  record(o: { name: string }): Promise<{ path: string }>
  stopRecord(): Promise<{ path: string; bytes: number }>
  playFile(o: Take): Promise<Partial<Reading>>
  finish(): Promise<void>
}
const probe = registerPlugin<Probe>('EqProbe')

interface PlanFile { name: string; file: string; ms?: number; library?: string }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function runEqProbe(library: Track[], play: (t: Track, list: Track[]) => void, setPlaying: (on: boolean) => void, say: (s: string) => void) {
  const plan = JSON.parse(String((await Filesystem.readFile({ path: 'probe/plan.json', directory: Directory.External, encoding: Encoding.UTF8 })).data)) as { files: PlanFile[]; check?: string }
  const dir = (await Filesystem.getUri({ path: 'probe', directory: Directory.External })).uri.replace(/^file:\/\//, '')
  const { gains, preamp } = systemEqCurve()
  const check = THIRD_OCTAVES.map((f) => (f === 1015.9 ? 10 : 0))
  const wasOn = getSetting('systemeq') === true
  // the live effect off while measuring, so nothing else is on our sound
  if (wasOn) setSetting('systemeq', false)
  const log: unknown[] = []
  try {
    await wait(800)
    await probe.prepareMeter()
    for (const f of plan.files) {
      const takes: [string, Partial<Take>][] = [
        ['off', { eq: false }],
        ['on', { eq: true, gains, preamp }],
        ['nopre', { eq: true, gains, preamp: 0 }],
        ...(f.name === plan.check ? [['check', { eq: true, gains: check, preamp: 0 }] as [string, Partial<Take>]] : []),
      ]
      for (const [take, o] of takes) {
        say(`Measuring ${f.name} (${take})`)
        const r = await probe.playFile({ path: `${dir}/${f.file}`, freqs: THIRD_OCTAVES, ms: f.ms, meter: true, ...o })
        await wait(800)
        log.push({ file: f.name, take, ...r })
      }
    }
    void library; void play; void setPlaying; void logLine
    await Filesystem.writeFile({ path: 'probe/result.json', directory: Directory.External, encoding: Encoding.UTF8, data: JSON.stringify({ gains, preamp, freqs: THIRD_OCTAVES, eq: getEq(), normalize: getSetting('normalize'), log }, null, 1) })
    say('Measurement done')
  } finally {
    await probe.finish().catch(() => {})
    if (wasOn) setSetting('systemeq', true)
  }
}
