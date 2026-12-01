// Run after compiling the macOS main bundle. Regression: webpack's parser
// replaced dynamic createRequire(...) with undefined, so the packaged app
// silently reported an unavailable native player despite bundling the addon.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const file = process.argv[2]
if (!file) throw new Error('Pass the compiled macOS main bundle')
const bundle = fs.readFileSync(file, 'utf8')
for (const addon of ['player.node', 'embed.node']) {
  const index = bundle.indexOf(`"${addon}"`)
  assert(index >= 0, `${addon} absent from macOS main bundle`)
  const code = bundle.slice(index - 150, index + 300)
  const pathMatch = /const\s+([\w$]+)=[^;]*join\(process\.resourcesPath,"mac-native","(?:player|embed)\.node"\)/.exec(code)
  assert(pathMatch, `Could not find fixed ${addon} path in bundle`)
  assert(new RegExp(`\\brequire\\(${pathMatch[1].replaceAll('$', '\\$')}\\)`).test(code), `${addon} must load through Node require in compiled bundle`)
}
console.log('Compiled macOS main bundle preserves the Node native addon loader')
