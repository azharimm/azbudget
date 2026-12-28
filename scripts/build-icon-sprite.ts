/**
 * Builds `public/icons/sprite.svg` from the individual Lucide SVGs copied from
 * Leon's mockup. Run after changing the icon set: `bun run icons:build`.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '..')
const iconsDir = path.join(root, 'public', 'icons')
const files = readdirSync(iconsDir)
  .filter((name) => name.endsWith('.svg') && name !== 'sprite.svg')
  .sort()

const symbols = files.map((file) => {
  const name = path.basename(file, '.svg')
  const source = readFileSync(path.join(iconsDir, file), 'utf8')
  const match = source.match(/<svg[^>]*>([\s\S]*)<\/svg>/)
  if (!match?.[1]) throw new Error(`Could not parse SVG body for ${file}`)
  return (
    `<symbol id="i-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${match[1].trim()}</symbol>`
  )
})

const sprite =
  '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" ' +
  'style="position:absolute;width:0;height:0;overflow:hidden">' +
  symbols.join('') +
  '</svg>\n'

writeFileSync(path.join(iconsDir, 'sprite.svg'), sprite)
console.log(`sprite.svg written with ${symbols.length} symbols`)
