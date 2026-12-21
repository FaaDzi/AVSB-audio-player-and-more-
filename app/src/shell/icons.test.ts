// §139 B1: an icon name without a drawing shows nothing
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ICONS } from './icons.gen'
import map from './icons.map.json'
import { ALL_PAGES } from './settings/pages'

it('every icon name has a drawing', () => {
  const src = join(__dirname, '..')
  const used = new Set<string>()
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(f) || /\.test\.|icons\.gen/.test(f)) continue
    const code = readFileSync(join(src, f), 'utf8')
    for (const m of code.matchAll(/(?:<Icon name|\bicon)(?:=|: )['"]([a-z0-9_]+)['"]/g)) used.add(m[1])
    // the answers of cond ? 'a' : 'b'
    for (const m of code.matchAll(/(?:<Icon name|\bicon)=\{([^}]+)\}/g)) for (const n of m[1].matchAll(/[?:] '([a-z0-9_]+)'/g)) used.add(n[1])
  }
  const pages = JSON.stringify(ALL_PAGES)
  for (const m of pages.matchAll(/"icon":"([a-z0-9_]+)"/g)) used.add(m[1])
  expect(used.size).toBeGreaterThan(150)
  expect([...used].filter((n) => !ICONS[n])).toEqual([])
})

it('the drawings are up to date with the map', () => {
  expect(Object.keys(ICONS).sort()).toEqual(Object.keys(map).sort())
})

it('corners come from the one scale in tokens.css (pills, circles and hairline bars aside)', () => {
  const bad: string[] = []
  for (const f of readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))) {
    for (const m of readFileSync(join(__dirname, f), 'utf8').matchAll(/border(?:-[a-z]+)*-radius:\s*([^;}]+)/g)) {
      for (const n of m[1].matchAll(/([\d.]+)px/g)) if (+n[1] > 4 && +n[1] < 999) bad.push(`${f}: ${m[0]}`)
    }
  }
  expect(bad).toEqual([])
})
