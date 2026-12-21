/**
 * §134: the KU100 dummy head (SADIE II D1, University of York, Apache-2.0) as a second clean base,
 * built by the app's own SOFA import (src/spatial/sofa.ts, the same processing as scripts/build_hrirs.py),
 * written to public/data/hrir/sadie-ku100.json and added to index.json (its own group).
 *
 * Needs data/raw/hrtf/sadie/D1_48K_24bit_256tap_FIR_SOFA.sofa, from
 * https://zenodo.org/records/12092466/files/D1_HRIR_SOFA.zip (unzip that one file).
 * Usage (from app/): npx vite-node scripts/build_ku100.ts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildHrirSet, readSofa } from '../src/spatial/sofa'

const ROOT = join(import.meta.dirname, '..', '..')
const SOFA = join(ROOT, 'data', 'raw', 'hrtf', 'sadie', 'D1_48K_24bit_256tap_FIR_SOFA.sofa')
const OUT = join(ROOT, 'app', 'public', 'data', 'hrir')
const ID = 'sadie-ku100'
const NAME = 'Clean studio (Neumann KU100)'
const SOURCE = 'SADIE II D1, University of York (Armstrong et al. 2018), Apache-2.0; KU100 dummy head, diffuse-field equalised'

const b64 = (x: Float32Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('base64')

const buf = readFileSync(SOFA)
const data = await readSofa(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'D1.sofa')
const set = buildHrirSet(data, { name: NAME, source: SOURCE })
const file = { id: ID, name: NAME, source: SOURCE, sampleRate: set.sampleRate, stepDeg: set.stepDeg, taps: set.ring[0].left.length, ring: set.ring.map((p) => ({ l: b64(p.left), r: b64(p.right) })) }
writeFileSync(join(OUT, `${ID}.json`), JSON.stringify(file))

const indexPath = join(OUT, 'index.json')
const index = (JSON.parse(readFileSync(indexPath, 'utf8')) as { id: string }[]).filter((e) => e.id !== ID)
index.push({ id: ID, name: NAME, source: SOURCE, group: ID } as { id: string })
writeFileSync(indexPath, JSON.stringify(index, null, 1) + '\n')
console.log(`${ID}: ${set.ring.length} directions x ${file.taps} taps`)
