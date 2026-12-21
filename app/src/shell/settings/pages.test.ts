// §139 A4: a setting nothing reads is a switch that does nothing
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEFAULTS } from './pages'

/** Found 2026-12-21, waiting for the owner: remove them or make them work. */
const KNOWN = ['tourney_uncalibrated_ref', 'levelmatch', 'air_mode']

it('every settings row is read somewhere', () => {
  const src = join(__dirname, '../..')
  const code = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/settings[\\/]pages\.ts$/.test(f))
    .map((f) => readFileSync(join(src, f), 'utf8')).join('\n')
  const unread = Object.keys(DEFAULTS).filter((id) => !new RegExp(`['"\`.]${id}\\b`).test(code))
  expect(unread.filter((id) => !KNOWN.includes(id))).toEqual([])
})
