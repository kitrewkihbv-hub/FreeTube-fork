// Test Watch's actual media-error and queued-recovery methods; no network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')
const take = (start, end) => { const a = source.indexOf(start), b = source.indexOf(end, a); assert.ok(a >= 0 && b > a); return source.slice(a, b) }
const handler = take('    handlePlayerError: function (error) {', '    handleActiveFormatUnavailable:')
const reload = take('    async reloadView(', '    resetVideoState:')
const flush = take('    flushPendingMediaRecovery() {', '    async onSabrReloadRequested(')
const logs = [], calls = []
const navigator = { onLine: true }
const ctx = vm.createContext({ shaka: { util: { Error: { Code: { HTTP_ERROR: 1002, BAD_HTTP_STATUS: 1001, VIDEO_ERROR: 3016 } } } }, navigator, MANIFEST_TYPE_DASH: 'application/dash+xml', console: { warn: x => logs.push(x) }, Date })
const methods = vm.runInContext(`({${handler}${reload}${flush}})`, ctx)
const videoError = code => ({ code: 3016, data: [code, 'SECRET-URL'] })
const host = {
  ...methods, smartDirect: true, smartNextStage: 101, activeFormat: 'legacy', videoPlayerLoaded: false,
  videoId: 'abcdefghijk', $route: { params: { id: 'abcdefghijk' } },
  sabrRecoveryVideoId: 'abcdefghijk', sabrRecoveryAttempts: 0, sabrRecoveryPending: false,
  isReloadingView: false, pendingMediaRecovery: null,
  handleWatchProgressAutoSaveWhenProgressEnabled() {},
  onSabrReloadRequested: (stage, reason) => calls.push([stage, reason]),
  handleActiveFormatUnavailable: () => { throw Error('must not fall back to unrelated audio') }
}
;(async () => {
  host.manifestSrc = 'data:application/dash+xml,synthetic'
  host.manifestMimeType = 'application/dash+xml'
  host.enableDashFormat = () => { host.activeFormat = 'dash' }
  host.handlePlayerError(videoError(4))
  assert.equal(host.activeFormat, 'dash', 'try existing DASH before abandoning the authenticated candidate')
  assert.equal(calls.length, 0)
  assert.match(logs.join('\n'), /recovery=existing-dash/)
  // DASH failure advances to the next client; it must not cycle to legacy.
  host.handlePlayerError(videoError(4))
  assert.deepEqual(calls, [[101, 'media']]); calls.length = 0
  host.activeFormat = 'legacy'; host.manifestSrc = null
  host.handlePlayerError(videoError(4))
  assert.deepEqual(calls, [[101, 'media']]); assert.equal(host.pendingMediaRecovery, null)
  assert.match(logs.join('\n'), /media=video-error; code=4; format=legacy; loaded=false/)
  assert.doesNotMatch(logs.join('\n'), /SECRET/)
  calls.length = 0
  host.isReloadingView = true
  host.handlePlayerError(videoError(3))
  assert.equal(calls.length, 0); assert.equal(host.pendingMediaRecovery.stage, 101)
  host.isReloadingView = false; host.sabrRecoveryPending = true; host.flushPendingMediaRecovery()
  assert.equal(calls.length, 0)
  host.sabrRecoveryPending = false; host.flushPendingMediaRecovery()
  assert.deepEqual(calls, [[101, 'media']])
  calls.length = 0; host.isReloadingView = true
  host.handlePlayerError(videoError(4)); host.$route.params.id = 'different'; host.isReloadingView = false; host.flushPendingMediaRecovery()
  assert.equal(calls.length, 0); assert.equal(host.pendingMediaRecovery, null, 'stale video recovery is discarded')
  host.$route.params.id = host.videoId
  host.handlePlayerError(videoError(1)); assert.equal(calls.length, 0, 'abort is not recovered')
  navigator.onLine = false; host.handlePlayerError(videoError(2)); assert.equal(calls.length, 0, 'offline network is not repeatedly reloaded'); navigator.onLine = true
  host.sabrRecoveryAttempts = 2; host.handlePlayerError(videoError(4))
  assert.match(host.errorMessage, /VIDEO_ERROR/); assert.equal(calls.length, 0, 'recovery budget is bounded')
  host.sabrRecoveryAttempts = 0; host.errorMessage = null
  // Error emitted while reloadView is active must drain after its finally block.
  Object.assign(host, {
    backendPreference: 'local', pendingRouteReload: false, defaultVideoFormat: 'legacy', $refs: {},
    handleRouteChange: async () => {}, resetVideoState() {}, checkIfTimestamp() {}, checkIfPlaylist() {}, setViewingModeOnRouteChange() {},
    getVideoInformationLocal: async () => { host.handlePlayerError(videoError(4)); assert.equal(calls.length, 0) }
  })
  await host.reloadView()
  assert.deepEqual(calls, [[101, 'media']], 'recovery queued during reload is not lost')
  console.log('TV media VIDEO_ERROR bounded recovery and queue tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
