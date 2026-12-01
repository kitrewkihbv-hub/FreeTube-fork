// Exercise the real marker-based gate without an Electron or network session.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const main = fs.readFileSync('src/main/index.js', 'utf8')
const begin = main.indexOf('  function isNativeExperimentEnabled() {')
const end = main.indexOf('\n  let nativePlaybackBroker', begin)
assert.ok(begin >= 0 && end > begin)
function enabled({ platform = 'darwin', packaged = true, override, marker = false } = {}) {
  const env = override === undefined ? {} : { MACTUBE_NATIVE_PLAYER: override }
  const source = `${main.slice(begin, end)}\nisNativeExperimentEnabled()`
  return vm.runInNewContext(source, {
    process: { platform, env, resourcesPath: '/own/resources' }, app: { isPackaged: packaged }, path,
    existsSync: file => { assert.equal(file, '/own/resources/mac-native/experiment-enabled.txt'); return marker }
  })
}
assert.equal(enabled(), false, 'standard builds remain off')
assert.equal(enabled({ marker: true }), true, 'test bundle activates automatically')
assert.equal(enabled({ marker: true, override: '0' }), false, 'explicit disable works')
assert.equal(enabled({ override: '1' }), true, 'explicit launch opt-in works')
assert.equal(enabled({ marker: true, platform: 'linux' }), false)
assert.equal(enabled({ marker: true, packaged: false }), false)
console.log('Native experiment activation and standard-build isolation passed')
