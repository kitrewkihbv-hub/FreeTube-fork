// Synthetic Web-first selection and Watch recovery; no network or credentials.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { chooseWebFirst, usableWebSabr } = require('../src/renderer/helpers/player/webFirstPlayback.cjs')
const source = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')
const good = () => ({ info: {
  playability_status: { status: 'OK' }, basic_info: {}, primary_info: {},
  secondary_info: { owner: {}, metadata: { rows: [] } },
  streaming_data: { adaptive_formats: [{}], server_abr_streaming_url: 'synthetic' },
  player_config: { media_common_config: { media_ustreamer_request_config: { video_playback_ustreamer_config: 'synthetic' } } }
}, selectedPlayer: 'web', poToken: 'synthetic-proof' })
const smart = { selectedPlayer: 'tv-session', smartDirect: true }
const start = source.indexOf('        const afterWebFailure =')
const end = source.indexOf('        if (!isCurrent()) return', start)
assert.ok(start >= 0 && end > start)
const selectionCode = source.slice(start, end)
let calls = [], webValue = good(), current = true
const ctx = vm.createContext({
  chooseWebFirst, SMART_AFTER_WEB_STAGE: 102,
  process: { env: { IS_ELECTRON: true } },
  getLocalVideoInfo: async (_id, opts) => {
    calls.push(opts.smartPlayback ? ['smart', opts.playerFallbackStage] : ['web', opts.playerFallbackStage])
    return opts.smartPlayback ? smart : webValue
  },
  withPlaybackTimeout: work => work(),
})
const select = vm.runInContext(`(async function (playerFallbackStage, tryDirectRecovery) { const requestedVideoId = 'abcdefghijk'; const onProgress = () => {}; const isCurrent = () => current(); ${selectionCode} return videoInfo })`, Object.assign(ctx, { current: () => current }))
;(async () => {
  assert.equal(usableWebSabr(good()), true)
  const host = { enableSabr: true, activeFormat: 'dash' }
  let result = await select.call(host, 0, false)
  assert.equal(result.webFirst, true); assert.deepEqual(calls, [['web', 0]])
  for (const bad of [
    { info: { playability_status: { status: 'LOGIN_REQUIRED' } } },
    { info: { ...good().info, basic_info: { is_live: true } } },
    { info: { ...good().info, streaming_data: { adaptive_formats: [] } } },
    { info: { ...good().info, player_config: null }, poToken: 'synthetic-proof' },
    { ...good(), poToken: undefined },
  ]) {
    calls = []; webValue = bad
    result = await select.call(host, 0, false)
    assert.equal(result, smart); assert.deepEqual(calls, [['web', 0], ['smart', 0]])
  }
  webValue = good(); calls = []
  result = await select.call(host, 102, true)
  assert.equal(result, smart); assert.deepEqual(calls, [['smart', 0]], 'Web failure re-enters the original signed-in-first path without looping')
  calls = []; await select.call(host, 101, false)
  assert.deepEqual(calls, [['smart', 101]], 'existing anonymous-only recovery is preserved')
  calls = []; await select.call({ ...host, enableSabr: false }, 0, false)
  assert.deepEqual(calls, [['smart', 0]], 'SABR-disabled preference is preserved')
  calls = []; await select.call({ ...host, activeFormat: 'legacy' }, 0, false)
  assert.deepEqual(calls, [['smart', 0]], 'explicit legacy preference is preserved')
  calls = []; current = false
  await assert.rejects(select.call(host, 0, false)); assert.deepEqual(calls, [['web', 0]], 'navigation does not start a stale Smart request')
  current = true
  // Fetch failure, including any private exception text, triggers the same fallback.
  calls = []
  result = await chooseWebFirst({ enabled: true, tryWeb: async () => { throw Error('SECRET') }, trySmart: async () => smart })
  assert.equal(result, smart)

  const take = (a, b) => { const from = source.indexOf(a), to = source.indexOf(b, from); assert.ok(from >= 0 && to > from); return source.slice(from, to) }
  const methodsText = take('    handlePlayerError: function (error) {', '    handleActiveFormatUnavailable:') + take('    queueSmartAfterWeb() {', '    async onSabrReloadRequested(')
  const logs = [], reloads = []
  const watch = vm.runInNewContext(`({${methodsText}})`, {
    SMART_AFTER_WEB_STAGE: 102, MANIFEST_TYPE_DASH: 'application/dash+xml',
    shaka: { util: { Error: { Code: { HTTP_ERROR: 1002, BAD_HTTP_STATUS: 1001, VIDEO_ERROR: 3016 } } } },
    console: { warn: x => logs.push(x) }, navigator: { onLine: true }, Date
  })
  Object.assign(watch, {
    webFirst: true, videoId: 'abcdefghijk', $route: { params: { id: 'abcdefghijk' } },
    isReloadingView: false, sabrRecoveryPending: false, sabrRecoveryAttempts: 0,
    selectedPlayer: 'web', videoPlayerLoaded: true,
    handleWatchProgressAutoSaveWhenProgressEnabled() {},
    onSabrReloadRequested: (stage, reason) => reloads.push([stage, reason])
  })
  watch.handlePlayerError({ code: 1001, data: ['SECRET', 403] })
  assert.deepEqual(reloads, [[102, 'media']]); assert.doesNotMatch(logs.join('\n'), /SECRET/)
  reloads.length = 0; watch.isReloadingView = true
  watch.handlePlayerError({ code: 3016, data: [4, 'SECRET'] })
  assert.equal(reloads.length, 0); assert.equal(watch.pendingMediaRecovery.stage, 102)
  watch.isReloadingView = false; watch.flushPendingMediaRecovery()
  assert.deepEqual(reloads, [[102, 'media']])
  watch.sabrRecoveryVideoId = watch.videoId; watch.sabrRecoveryAttempts = 2
  watch.handlePlayerError({ code: 1001, data: ['SECRET', 403] })
  assert.match(watch.errorMessage, /could not recover/); assert.equal(reloads.length, 1)

  const reloadMethod = vm.runInNewContext(`({${take('    async onSabrReloadRequested(', '    ...mapActions([')}}).onSabrReloadRequested`, {
    SMART_AFTER_WEB_STAGE: 102, console: { warn() {} }, showToast() {}
  })
  const routes = []
  const recovery = {
    webFirst: true, videoId: 'abcdefghijk', $route: { params: { id: 'abcdefghijk' } },
    $refs: { player: { hasLoaded: true, isPaused: () => false } },
    getTimestamp: () => 13, reloadView: async (stage, position) => routes.push([stage, position]),
    flushPendingMediaRecovery() {}, queueSmartAfterWeb() { routes.push('queued') }
  }
  await reloadMethod.call(recovery)
  assert.deepEqual(routes, [[102, 13]], 'a Web SABR reload advances to Smart rather than Web-first again')
  recovery.isReloadingView = true
  await reloadMethod.call(recovery)
  assert.equal(routes.at(-1), 'queued', 'an early SABR reload is queued while a view reload is active')
  console.log('Web-first selection and bounded Smart fallback passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
