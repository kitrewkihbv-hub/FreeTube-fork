// Regression tests for the full-page loading spinner, independent of YouTube.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')

function testNoFormats() {
  const a = source.indexOf('        if ((!this.isUpcoming && !this.isLive && !this.isPostLiveDvr)')
  const b = source.indexOf('\n          let storyboard', a)
  assert.ok(a >= 0 && b > a)
  const code = `function check(result, enableSabr) { ${source.slice(a, b)}\n} }`
  const ctx = vm.createContext({ console })
  vm.runInContext(code, ctx)
  const host = { isUpcoming: false, isLive: false, isPostLiveDvr: false, isLoading: true, t: key => key, updateTitle() {}, handleVideoEnded() { throw Error('must not skip the video') } }
  ctx.check.call(host, { basic_info: { duration: 10 } }, true)
  assert.equal(host.isLoading, false, 'a missing Web response must not leave the spinner active')
  assert.equal(host.errorMessage, 'Video.Playback formats unavailable')
  host.isLoading = true
  ctx.check.call(host, { basic_info: { duration: 10 } }, false)
  assert.equal(host.isLoading, false)
  assert.equal(host.errorMessage, 'Video.Direct streaming unavailable')
}
async function testInvidiousTimeoutAndStaleResponse() {
  const a = source.indexOf('    getVideoInformationInvidious: function () {')
  const b = source.indexOf('    extractExpiryDateFromStreamingUrl:', a)
  assert.ok(a >= 0 && b > a)
  let rejectRequest, resolveRequest
  const pending = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject })
  const calls = []
  const ctx = vm.createContext({
    invidiousGetVideoInformation: () => pending,
    withPlaybackTimeout: fn => fn(),
    console: { error() {} },
    process: { env: { SUPPORTS_LOCAL_API: true } },
    showToast() {}, copyToClipboard() {}, WATCH_LOADING_LABELS: {},
  })
  const fn = vm.runInContext(`({${source.slice(a, b)}}).getVideoInformationInvidious`, ctx)
  const host = { firstLoad: true, videoId: 'c5DR-ygslmo', $route: { params: { id: 'c5DR-ygslmo' } }, watchLoadGeneration: 0, t: key => key, backendPreference: 'local', backendFallback: true, thumbnail: '', getUnavailableVideoThumbnail: () => 'missing', getVideoInformationLocal() { calls.push('local') } }
  const run = fn.call(host)
  assert.equal(host.isLoading, true)
  rejectRequest(new Error('Playback request timed out.'))
  await run
  assert.equal(host.isLoading, false, 'a timed-out fallback must end the full-page loader')
  assert.equal(host.errorMessage, 'Playback request timed out.')
  assert.deepEqual(calls, [], 'fallback errors cannot bounce back to local indefinitely')
  // A stale response after navigation must not modify the new watch view.
  const pending2 = new Promise(resolve => { resolveRequest = resolve })
  ctx.invidiousGetVideoInformation = () => pending2
  const next = fn.call(host)
  host.videoId = 'another-id1'; host.$route.params.id = 'another-id1'; host.watchLoadGeneration++
  resolveRequest({ error: 'old response' })
  await next
  assert.equal(host.errorMessage, 'Playback request timed out.')
  assert.match(source.slice(a, b), /withPlaybackTimeout\(\(\) => invidiousGetVideoInformation\(requestedVideoId\), 20000\)/)
  assert.match(source.slice(a, b), /withPlaybackTimeout\(\(\) => this\.createInvidiousDashManifest\(result\), 20000\)/)
}
async function testQueuedRouteChange() {
  const a = source.indexOf('    async reloadView('), b = source.indexOf('\n    resetVideoState:', a)
  assert.ok(a >= 0 && b > a)
  const method = vm.runInNewContext(`({${source.slice(a, b)}}).reloadView`)
  let finish, requests = 0
  const first = new Promise(resolve => { finish = resolve })
  const view = {
    isReloadingView: false, pendingRouteReload: false, $route: { params: { id: 'first-video' } }, $refs: {},
    handleRouteChange() {}, resetVideoState() {}, checkIfTimestamp() {}, checkIfPlaylist() {}, setViewingModeOnRouteChange() {}, flushPendingMediaRecovery() {},
    backendPreference: 'local', getVideoInformationLocal() { requests++; return requests === 1 ? first : Promise.resolve() }
  }
  view.reloadView = (...args) => method.call(view, ...args)
  const running = view.reloadView()
  await Promise.resolve()
  view.$route.params.id = 'next-video1'; view.pendingRouteReload = true
  finish(); await running
  assert.equal(requests, 2, 'a route change during recovery is processed after the current reload')
  assert.equal(view.videoId, 'next-video1'); assert.equal(view.isReloadingView, false)
}
;(async () => { testNoFormats(); await testInvidiousTimeoutAndStaleResponse(); await testQueuedRouteChange(); console.log('Watch loader, fallback timeout and navigation race tests passed') })().catch(error => { console.error(error); process.exitCode = 1 })
