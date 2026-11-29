const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { isGoogleVideoDirect, isTrustedYouTubeManifest, directStreamQuality, selectDirectClient } = require('../src/renderer/helpers/player/directClientSelection.cjs')
const { isDirectDashFormat, hasDirectDashPair } = require('../src/renderer/helpers/player/directDashRecovery.cjs')
const videoId = 'video123456'
const url = 'https://r1.googlevideo.com/videoplayback?n=raw&c=IOS'
const fmt = type => ({ mimeType: `${type}/mp4`, url, initRange: { start: '0', end: '4' }, indexRange: { start: '5', end: '9' } })
const response = formats => ({ candidate: { data: { playabilityStatus: { status: 'OK' }, videoDetails: { videoId }, streamingData: formats } }, session: { context: {} }, kind: 'ios' })
async function testSelection() {
  assert.equal(isGoogleVideoDirect({ url }), true)
  assert.equal(isGoogleVideoDirect({ signatureCipher: new URLSearchParams({ url, s: 'signature' }).toString() }), true)
  for (const bad of ['https://googlevideo.com.evil.test/videoplayback', 'http://r1.googlevideo.com/videoplayback', 'https://user@r1.googlevideo.com/videoplayback', 'https://r1.googlevideo.com/videoplayback?sabr=1', 'invalid']) assert.equal(isGoogleVideoDirect({ url: bad }), false)
  const dash = response({ adaptiveFormats: [fmt('audio'), fmt('video')] })
  const prog = response({ formats: [{ url, mimeType: 'video/mp4', audioQuality: 'AUDIO_QUALITY_MEDIUM' }] })
  const sabr = response({ serverAbrStreamingUrl: url, adaptiveFormats: [{ mimeType: 'audio/mp4' }, { mimeType: 'video/mp4' }] })
  assert.equal(directStreamQuality(dash.candidate.data, videoId), 2)
  assert.equal(directStreamQuality(prog.candidate.data, videoId), 1)
  assert.equal(directStreamQuality(sabr.candidate.data, videoId), 0)
  assert.equal(directStreamQuality(dash.candidate.data, 'wrong'), 0)
  assert.equal(isTrustedYouTubeManifest('https://www.youtube.com/api/manifest/hls/1'), true)
  assert.equal(isTrustedYouTubeManifest('https://youtube.com.evil.test/api/manifest'), false)
  const live = response({ hlsManifestUrl: url }); live.candidate.data.videoDetails.isLive = true
  assert.equal(directStreamQuality(live.candidate.data, videoId), 2)
  live.candidate.data.streamingData.hlsManifestUrl = 'https://evil.test/live'
  assert.equal(directStreamQuality(live.candidate.data, videoId), 0)
  let order = []
  const run = (name, item) => async () => { order.push(name); if (item instanceof Error) throw item; return item }
  assert.equal(await selectDirectClient([run('ios', dash), run('vr', dash)], videoId), dash)
  assert.deepEqual(order, ['ios'])
  order = []
  const vr = { ...dash, kind: 'android-vr' }
  assert.equal(await selectDirectClient([run('ios', prog), run('vr', vr)], videoId), vr)
  assert.deepEqual(order, ['ios', 'vr'], 'full adaptive pair preferred over progressive')
  assert.equal(await selectDirectClient([run('ios', prog), run('vr', new Error('failed'))], videoId), prog)
  assert.equal(await selectDirectClient([run('ios', sabr), run('vr', new Error('failed'))], videoId), null)
}
async function testIosWire() {
  const { Session, ClientType, Constants } = await import('youtubei.js')
  const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const extract = start => { const a = source.indexOf(start), b = source.indexOf('\n/**', a); assert.ok(a >= 0 && b > a); return source.slice(a, b) }
  const requests = []
  const mockFetch = async (request, init) => { requests.push({ headers: init.headers, body: JSON.parse(init.body) }); return new Response('{}') }
  const ctx = vm.createContext({ Session, ClientType, Constants, createInnertube: async opts => ({ session: await Session.create({ client_type: opts.clientType, user_agent: opts.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: opts.fetchFunc }) }) })
  vm.runInContext(extract('async function createIosVideoSession(') + '\n' + extract('function createPlayerRequestBody('), ctx)
  const ios = await ctx.createIosVideoSession('matching-visitor', 'video-proof', mockFetch)
  await ios.actions.execute('/player', ctx.createPlayerRequestBody(videoId, 42, ios.po_token, 'IOS'))
  assert.equal(ios.logged_in, false); assert.equal(requests.length, 1)
  assert.equal(requests[0].body.context.client.clientName, 'iOS')
  assert.equal(requests[0].body.context.client.visitorData, 'matching-visitor')
  assert.equal(requests[0].body.serviceIntegrityDimensions.poToken, 'video-proof')
  assert.equal(requests[0].headers.get('x-youtube-client-name'), '5')
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.match(source, /if \(!enableSabr && process\.env\.IS_ELECTRON && proofSource !== 'smarttube-homepage'\)/)
  assert.match(source, /if \(enableSabr && info\.streaming_data\.server_abr_streaming_url\)/)
  assert.match(source, /createPlayerRequestBody\(id, player\.signature_timestamp, contentPoToken, 'WEB'\)/)
  assert.doesNotMatch(source, /createAuthenticatedEmbeddedVideoSession/)
}
async function testSettingPersistence() {
  const source = fs.readFileSync('src/renderer/store/modules/settings.js', 'utf8')
  const helpers = source.slice(source.indexOf('const capitalize ='), source.indexOf('/*****/', source.indexOf('const capitalize ='))).replace('export const ', 'const ')
  const state = source.slice(source.indexOf('const state = {'), source.indexOf('\nconst sideEffectHandlers =', source.indexOf('const state = {')))
  const loop = source.slice(source.indexOf('const getters = {}'), source.indexOf('Object.assign(state, customState)'))
  const grabStart = source.indexOf('  grabUserSettings: async (')
  const grabEnd = source.indexOf('  // Should be a root action', grabStart)
  const db = new Map()
  const code = `${helpers}\n${state}\nconst sideEffectHandlers = {}; const settingsWithSideEffects = [];\n${loop}\nconst customActions = { ${source.slice(grabStart, grabEnd)} };\nglobalThis.store = { state, getters, mutations, actions, customActions }`
  const ctx = vm.createContext({ process: { env: { SUPPORTS_LOCAL_API: true } }, MAIN_PROFILE_ID: 'main', DBSettingHandlers: { upsert: async (key, value) => db.set(key, value), find: async () => [...db].map(([_id, value]) => ({ _id, value })) }, console })
  vm.runInContext(code, ctx)
  const store = ctx.store
  const commit = (key, value) => store.mutations[key](store.state, value)
  assert.equal(store.getters.getEnableSabr(store.state), true)
  await store.actions.updateEnableSabr({ commit }, false)
  assert.equal(db.get('enableSabr'), false); assert.equal(store.getters.getEnableSabr(store.state), false)
  store.state.enableSabr = true
  await store.customActions.grabUserSettings({ commit, dispatch() {}, state: store.state })
  assert.equal(store.getters.getEnableSabr(store.state), false, 'saved switch survives reload')
}

async function testWatchSelection() {
  const source = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')
  const start = source.indexOf('          if (result.streaming_data?.adaptive_formats.length > 0) {')
  const end = source.indexOf('\n        }\n\n        if (this.activeFormat', start)
  assert.ok(start >= 0 && end > start)
  const code = `async function choose(enableSabr, tryDirectRecovery, result, videoInfo, storyboard) { const poToken = 'proof', clientInfo = {}, isCurrent = () => true, onProgress = () => {}; ${source.slice(start, end)}}`
  const ctx = vm.createContext({ isGoogleVideoDirect, hasDirectDashPair, MANIFEST_TYPE_DASH: 'dash', MANIFEST_TYPE_SABR: 'sabr', console: { warn() {} }, window: { innerWidth: 1000 } })
  vm.runInContext(code, ctx)
  const parsed = (audio, override = {}) => ({ has_audio: audio, has_video: !audio, url, init_range: {}, index_range: {}, ...override })
  const result = formats => ({ streaming_data: { adaptive_formats: formats, server_abr_streaming_url: url }, player_config: { media_common_config: { media_ustreamer_request_config: {} } } })
  const makeHost = () => ({ legacyFormats: [], t: x => x, updateTitle() {}, enableLegacyFormat() { this.activeFormat = 'legacy' }, createLocalDashManifest: async () => 'direct-dash', createLocalSabrManifest: () => 'sabr-manifest' })
  let host = makeHost(), r = result([parsed(true), parsed(false), parsed(false, { url: undefined })])
  await ctx.choose.call(host, false, false, r, { info: r }, undefined)
  assert.equal(host.manifestMimeType, 'dash'); assert.equal(host.manifestSrc, 'direct-dash')
  host = makeHost(); await ctx.choose.call(host, true, false, r, { info: r }, undefined)
  assert.equal(host.manifestMimeType, 'sabr', 'on retains build 40 SABR selection')
  host = makeHost(); r = result([parsed(true, { url: undefined }), parsed(false, { url: undefined })])
  await ctx.choose.call(host, false, false, r, { info: r }, undefined)
  assert.equal(host.errorMessage, 'Video.Direct streaming unavailable'); assert.equal(host.manifestSrc, null)
  host = makeHost(); host.legacyFormats = [{ url }]
  await ctx.choose.call(host, false, false, r, { info: r }, undefined)
  assert.equal(host.activeFormat, 'legacy'); assert.equal(host.manifestSrc, null)
  host = makeHost(); host.createLocalDashManifest = async () => { throw Error('bad manifest') }
  r = result([parsed(true), parsed(false)])
  await ctx.choose.call(host, false, false, r, { info: r }, undefined)
  assert.equal(host.errorMessage, 'Video.Direct streaming unavailable', 'DASH failure must not silently re-enable SABR')
  const settings = fs.readFileSync('src/renderer/store/modules/settings.js', 'utf8')
  const ui = fs.readFileSync('src/renderer/components/PlayerSettings/PlayerSettings.vue', 'utf8')
  assert.match(settings, /enableSabr: true/); assert.match(ui, /store\.dispatch\('updateEnableSabr', value\)/)
  assert.match(source, /getLocalVideoInfo\(requestedVideoId, \{ playerFallbackStage, enableSabr: this\.enableSabr, smartPlayback: true, onProgress \}\)/)
  const filterPos = source.indexOf('format_filter: directOnly')
  assert.ok(filterPos > 0); assert.match(source.slice(filterPos, filterPos + 220), /isGoogleVideoDirect/)
}
Promise.resolve().then(testSelection).then(testIosWire).then(testSettingPersistence).then(testWatchSelection).then(() => console.log('SABR toggle, direct-client selection and iOS wire tests passed')).catch(error => { console.error(error); process.exitCode = 1 })
