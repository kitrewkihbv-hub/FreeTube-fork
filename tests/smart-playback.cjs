// Offline tests for the SmartTube-inspired path integrated into MacTube.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { SMART_CLIENTS, withPlaybackTimeout, selectSmartClient, originalAudioTrack } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const id = 'c5DR-ygslmo'
const url = 'https://r1.googlevideo.com/videoplayback?n=example'
const adaptive = type => ({ mimeType: `${type}/mp4`, url, initRange: { start: 0, end: 100 }, indexRange: { start: 101, end: 200 } })
const data = streams => ({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id }, streamingData: streams })
const dash = data({ adaptiveFormats: [adaptive('audio'), adaptive('video')] })
const progressive = data({ formats: [{ mimeType: 'video/mp4', audioQuality: 'MEDIUM', url }] })
const wrap = (kind, candidate = dash) => ({ kind, candidate: { data: candidate } })
async function testSelection() {
  let calls = []
  const chosen = await selectSmartClient(id, 0, async kind => { calls.push(kind); return wrap(kind, kind === 'tv' ? progressive : dash) })
  assert.equal(chosen.kind, 'visionos'); assert.equal(chosen.smartNextStage, 2)
  assert.deepEqual(calls, ['tv', 'visionos'])
  calls = []
  const later = await selectSmartClient(id, 2, async kind => { calls.push(kind); return wrap(kind) })
  assert.equal(later.kind, 'ios'); assert.equal(later.smartNextStage, 3); assert.deepEqual(calls, ['ios'])
  const live = { ...dash, videoDetails: { videoId: id, isLiveContent: true } }
  assert.equal(await selectSmartClient(id, 0, async kind => wrap(kind, live)), null)
  const drm = data({ adaptiveFormats: [{ ...adaptive('audio'), drmFamilies: ['WIDEVINE'] }, adaptive('video')] })
  assert.equal(await selectSmartClient(id, 0, async kind => wrap(kind, drm)), null)
  const onlyProg = await selectSmartClient(id, 0, async kind => wrap(kind, progressive))
  assert.equal(onlyProg.kind, 'tv'); assert.equal(onlyProg.smartNextStage, 1)
  assert.equal(await selectSmartClient(id, SMART_CLIENTS.length, () => { throw Error('must not run') }), null)
  calls = []
  const afterHang = await selectSmartClient(id, 0, kind => { calls.push(kind); return kind === 'tv' ? new Promise(() => {}) : wrap(kind) }, 5)
  assert.equal(afterHang.kind, 'visionos'); assert.deepEqual(calls, ['tv', 'visionos'])
  await assert.rejects(withPlaybackTimeout(() => new Promise(() => {}), 5), /timed out/)
  const dubbed = { active: true, roles: ['alternate', 'dub'], label: 'Dubbed' }
  const original = { active: false, roles: ['main'], label: 'Original' }
  assert.equal(originalAudioTrack([dubbed, original]), original)
  assert.equal(originalAudioTrack([{ roles: ['main', 'description'] }, dubbed]), null)
  assert.equal(originalAudioTrack(null), null)
}
async function testRealClientWiring() {
  const { Session, ClientType, Constants } = await import('youtubei.js')
  const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const a = source.indexOf('async function getSmartTubeDirectInfo('), b = source.indexOf('\n/**', a)
  assert.ok(a >= 0 && b > a)
  const requests = []
  const fetch = async (request, init) => {
    const body = JSON.parse(init.body)
    requests.push({ url: request.url, body, headers: init.headers, credentials: init.credentials, redirect: init.redirect })
    return new Response(JSON.stringify(request.url.includes('/player') ? dash : { contents: {} }))
  }
  const sessions = []
  const createInnertube = async opts => {
    const session = await Session.create({ client_type: opts.clientType, user_agent: opts.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: opts.fetchFunc })
    sessions.push(session)
    return { session }
  }
  const ctx = vm.createContext({
    fetch, AbortController, setTimeout, clearTimeout, process: { env: { IS_ELECTRON: true } },
    PlayerCache: class {}, UniversalCache: class {}, Player: { create: async () => ({ signature_timestamp: 42 }) },
    ClientType, Constants, createInnertube, selectSmartClient, withPlaybackTimeout,
    createPlayerRequestBody: (videoId, signatureTimestamp, poToken, client) => ({ videoId, playbackContext: { contentPlaybackContext: { signatureTimestamp } }, serviceIntegrityDimensions: { poToken }, client }),
    createWatchNextRequestBody: videoId => ({ videoId }), Utils: { generateRandomString: () => 'cpn' },
    YT: { VideoInfo: class { constructor(response, actions) { this.response = response; this.actions = actions; this.streaming_data = { formats: [] }; this.primary_info = {}; this.secondary_info = { owner: {}, metadata: { rows: [] } } } } },
    decipherFormats: async (formats, player) => { assert.equal(formats.length, 0); assert.equal(player.signature_timestamp, 42) },
    accountSessionGeneration: 1, accountInnertube: null, getYouTubeAccountInnertube: async () => null,
    extractLocalContentDisclosures: () => null, createYouTubeWatchTracker: () => { throw Error('account must not be used') }
  })
  vm.runInContext(source.slice(a, b), ctx)
  const progress = []
  const result = await ctx.getSmartTubeDirectInfo(id, 0, stage => progress.push(stage))
  assert.deepEqual(progress, ['player', 'tv', 'details', 'formats'])
  assert.equal(result.smartDirect, true); assert.equal(result.selectedPlayer, 'tv'); assert.equal(result.smartNextStage, 1)
  assert.equal(result.info.actions, sessions[1].actions, 'metadata uses Web actions')
  assert.equal(sessions[1].player, sessions[0].player, 'DASH uses the matching decipher player')
  assert.equal(requests.length, 2)
  assert.equal(requests[0].body.context.client.clientName, 'TVHTML5')
  assert.equal(requests[0].headers.get('x-youtube-client-name'), '7')
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.equal(requests[0].body.videoId, id)
  assert.equal(requests[1].body.context.client.clientName, 'WEB')
  assert.equal(requests[1].headers.get('authorization'), null)
  for (const req of requests) { assert.equal(req.credentials, 'omit'); assert.equal(req.redirect, 'error') }
}
;(async () => { await testSelection(); await testRealClientWiring(); console.log('SmartTube-inspired integrated client selection, audio and wire checks passed') })().catch(error => { console.error(error); process.exitCode = 1 })
