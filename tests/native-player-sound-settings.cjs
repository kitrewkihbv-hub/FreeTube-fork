const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const component = fs.readFileSync('src/renderer/components/FtNativeMacVideoPlayer/FtNativeMacVideoPlayer.vue', 'utf8')
const a = component.indexOf('function initialSound() {'), b = component.indexOf('\nfunction toggleMuted()', a)
assert.ok(a >= 0 && b > a)
function read(values) {
  const sessionStorage = { getItem: key => Object.hasOwn(values, key) ? values[key] : null }
  return vm.runInNewContext(`(${component.slice(a, b)})()`, { sessionStorage })
}
for (const [values, volume, muted] of [
  [{ volume: '0.25', muted: 'true' }, 0.25, true],
  [{ defaultVolume: '0.4', muted: 'false' }, 0.4, false],
  [{ volume: '0', defaultVolume: '1' }, 0, false],
  [{ volume: 'NaN' }, 1, false],
  [{ volume: '5' }, 1, false],
  [{}, 1, false]
]) {
  const result = read(values)
  assert.equal(result.volume, volume); assert.equal(result.muted, muted)
}
const unavailable = vm.runInNewContext(`(${component.slice(a, b)})()`, { sessionStorage: { getItem: () => { throw Error('blocked') } } })
assert.equal(unavailable.volume, 1); assert.equal(unavailable.muted, false)
const sound = component.indexOf("controlNativePlayer('volume', sound.volume)")
const poll = component.indexOf('timer = setInterval(poll')
assert.ok(sound > 0 && poll > sound, 'apply sound settings before readiness and autoplay polling')
console.log('Native player initial sound preference checks passed')
