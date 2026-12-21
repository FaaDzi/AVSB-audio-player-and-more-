// Draws app/src/shell/icons.gen.ts: the Phosphor icons (MIT) the app uses, each in regular and fill, from
// app/src/shell/icons.map.json (the app's name for it → Phosphor's). "@name" is one of ours below.
// Run after changing the map: node scripts/build_icons.mjs
import { readFileSync, writeFileSync } from 'node:fs'

const app = new URL('../app/', import.meta.url)
const map = JSON.parse(readFileSync(new URL('src/shell/icons.map.json', app), 'utf8'))
const line = (body) => `<g fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round">${body}</g>`
// Phosphor has no earbuds and no "E" mark
const bud = (x) => `<path d="M${x + 34} 92a34 34 0 1 0-46 32v76a12 12 0 0 0 24 0v-76a34 34 0 0 0 22-32Z"/>`
const E = 'M144 88h-32v80h32M112 128h28'
const OWN = {
  earbuds: [line(bud(70) + bud(186)), `${bud(70)}${bud(186)}`],
  explicit: [
    line(`<rect x="40" y="40" width="176" height="176" rx="24"/><path d="${E}"/>`),
    `<path fill-rule="evenodd" d="M56 32h144a24 24 0 0 1 24 24v144a24 24 0 0 1-24 24H56a24 24 0 0 1-24-24V56a24 24 0 0 1 24-24Zm48 48v96h48v-16h-32v-24h28v-16h-28V96h32V80Z"/>`,
  ],
}
const read = (name, weight) => {
  const file = `${name}${weight === 'regular' ? '' : `-${weight}`}.svg`
  const svg = readFileSync(new URL(`node_modules/@phosphor-icons/core/assets/${weight}/${file}`, app), 'utf8')
  return svg.replace(/^<svg[^>]*>|<\/svg>\s*$/g, '')
}
const rows = Object.entries(map).map(([ours, theirs]) => {
  const art = theirs.startsWith('@') ? OWN[theirs.slice(1)] : [read(theirs, 'regular'), read(theirs, /^(shuffle|repeat)/.test(theirs) ? 'bold' : 'fill')] // filled shuffle and repeat look the same as plain
  return `  ${JSON.stringify(ours)}: ${JSON.stringify(art)},`
})
writeFileSync(new URL('src/shell/icons.gen.ts', app), `// Made by scripts/build_icons.mjs from icons.map.json. Icons: Phosphor (MIT), https://phosphoricons.com
export const ICONS: Record<string, [regular: string, fill: string]> = {
${rows.join('\n')}
}
`)
console.log(`${rows.length} icons`)
