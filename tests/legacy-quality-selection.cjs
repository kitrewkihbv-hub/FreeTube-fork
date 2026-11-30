// Exercise the real legacy-quality selector with synthetic formats.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = fs.readFileSync('src/renderer/components/FtShakaVideoPlayer/FtShakaVideoPlayer.vue', 'utf8')
const begin = source.indexOf('async function setLegacyQuality(')
const end = source.indexOf('\n// #endregion set quality', begin)
assert.ok(begin >= 0 && end > begin)
let chosen
const props = { legacyFormats: [] }
const context = vm.createContext({
  props, defaultQuality: { value: 'auto' }, hasMultipleAudioTracks: { value: true },
  events: { dispatchEvent: event => { chosen = event.detail.format } },
  CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail } },
})
const select = vm.runInContext(`(${source.slice(begin, end)})`, context)
;(async () => {
  const formats = [
    { height: 360, width: 640, bitrate: 500 },
    { height: 720, width: 1280, bitrate: 1200 },
    { height: 1080, width: 1920, bitrate: 2400 },
  ]
  props.legacyFormats = [...formats]
  await select(null, 720); assert.equal(chosen, formats[1])
  await select(null, 900); assert.equal(chosen, formats[1])
  await select(null, Infinity); assert.equal(chosen, formats[2])
  await select(null, 144); assert.equal(chosen, formats[0])
  const portrait = [
    { height: 640, width: 360, bitrate: 500 },
    { height: 1280, width: 720, bitrate: 1200 },
  ]
  props.legacyFormats = [...portrait]
  await select(null, 720); assert.equal(chosen, portrait[1])
  await select(null, 500); assert.equal(chosen, portrait[0])
  console.log('Legacy quality selection tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
