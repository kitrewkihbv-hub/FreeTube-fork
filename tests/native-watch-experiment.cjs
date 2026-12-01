const assert = require('node:assert/strict')
const fs = require('node:fs')
const watch = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')
const template = fs.readFileSync('src/renderer/views/Watch/Watch.vue', 'utf8')
const start = watch.indexOf('    async loadVideoInformation(')
const end = watch.indexOf('\n    onNativeMetadata(', start)
assert.ok(start >= 0 && end > start)
const method = watch.slice(start, end).trim().replace(/^async loadVideoInformation/, 'async function loadVideoInformation').replace(/,\s*$/, '')
const id = 'abcdefghijk'
async function exercise(mode, backend = 'local') {
  const calls = []
  const fakeWindow = { ftElectron: { getNativePlayerMode: async () => {
    if (mode === 'reject') throw new Error('synthetic')
    return mode
  } } }
  const fn = new Function('process', 'window', `return (${method})`)({ env: { IS_ELECTRON: true, SUPPORTS_LOCAL_API: true } }, fakeWindow)
  const ctx = {
    videoId: id, $route: { params: { id } }, watchLoadGeneration: 0, backendPreference: backend,
    nativePlaybackExperimental: false, isLoading: true, errorMessage: null,
    t: key => key, updateTitle: () => calls.push('title'),
    getVideoInformationLocal: async () => calls.push('local'),
    getVideoInformationInvidious: () => calls.push('invidious')
  }
  await fn.call(ctx)
  return { ctx, calls }
}
async function run() {
  for (const mode of ['available', 'embed', 'unavailable', 'embed-addon-missing', 'embed-addon-load', 'embed-runtime', 'reject', 'unexpected']) {
    const { ctx, calls } = await exercise(mode)
    assert.ok(!calls.includes('local') && !calls.includes('invidious'), 'experiment never starts old source cycling')
    assert.equal(ctx.isLoading, false)
    assert.equal(ctx.nativePlaybackExperimental, mode === 'available' || mode === 'embed')
    assert.equal(ctx.nativeEmbedExperimental, mode === 'embed')
    const suffix = ['embed-addon-missing', 'embed-addon-load', 'embed-runtime'].includes(mode) ? ` (${mode})` : ''
    assert.equal(ctx.errorMessage, mode === 'available' || mode === 'embed' ? null : 'Video.Native experiment unavailable' + suffix)
  }
  assert.ok((await exercise('off')).calls.includes('local'))
  assert.ok((await exercise('off', 'invidious')).calls.includes('invidious'))
  const errorStart = watch.indexOf('    onNativePlayerError(code) {')
  const errorEnd = watch.indexOf('\n    setViewingModeOnFirstLoad:', errorStart)
  assert.ok(errorStart >= 0 && errorEnd > errorStart)
  const onError = new Function(`return ({${watch.slice(errorStart, errorEnd)}}).onNativePlayerError`)()
  const errorContext = { nativePlaybackExperimental: true, t: key => key }
  onError.call(errorContext, 'hls-missing')
  assert.equal(errorContext.errorMessage, 'Video.Native experiment unavailable (hls-missing)')
  onError.call(errorContext, 'embed-attach')
  assert.equal(errorContext.errorMessage, 'Video.Native experiment unavailable (embed-attach)')
  onError.call(errorContext, 'https://secret.invalid')
  assert.equal(errorContext.errorMessage, 'Video.Native experiment unavailable', 'unknown codes cannot leak into UI')
  assert.match(template, /nativePlaybackExperimental && !isLoading && !errorMessage/)
  assert.match(template, /!nativePlaybackExperimental && !isLoading/)
  console.log('Native watch experiment selection and no-cycling checks passed offline')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
