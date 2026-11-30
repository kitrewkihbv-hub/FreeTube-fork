// Exercise the real integration using real youtubei.js request serialization,
// a synthetic TV player and fake responses; no network or account credentials.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { directStreamQuality, isGoogleVideoDirect } = require('../src/renderer/helpers/player/directClientSelection.cjs')
const { withPlaybackTimeout } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const { createTvPlayer, tvPlayerScriptUrl, timestampFromPlayer } = require('../src/renderer/helpers/player/tvPlayback.cjs')
const { SMART_TV_VERSION, SMART_TV_USER_AGENT, SMART_TV_SAMSUNG_VERSION, SMART_TV_SAMSUNG_USER_AGENT, SMART_TV_PROFILES, applyTvProofToContext } = require('../src/main/smartTvIdentity.cjs')
const { configureInnertubeHeaders } = require('../src/main/innertubeRequestHeaders.cjs')
const proof = { kind: 'tv-session', poToken: 'session-proof', visitorData: 'tv-visitor', livingRoomId: 'living-id=', playerUrl: 'https://www.youtube.com/s/player/hash/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js' }
const source = `(function(){function Box(url,s,sig){this.v={};if(sig)this.v.s=sig} Box.prototype.set=function(k,v){this.v[k]=v}; Box.prototype.get=function(k){return this.v[k]}; Box.prototype.transform=function(){this.v.n=this.v.n.split('').reverse().join('')}; function Factory(url,s,sig){var box=new Box(url,s,sig);box.set("alr","yes");return box} var cfg={signatureTimestamp:12345001}; }).call(this);`
const fmt = type => ({ mimeType: `${type}/mp4`, url: 'https://r1.googlevideo.com/videoplayback?n=abc&c=TVHTML5', initRange: { start: 0, end: 100 }, indexRange: { start: 101, end: 200 } })
const response = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'abcdefghijk' }, streamingData: { formats: [], adaptiveFormats: [fmt('video'), fmt('audio')] } }
;(async () => {
  const { Session, ClientType, Constants } = await import('youtubei.js')
  const local = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const a = local.indexOf('async function requestSmartTvCandidate('), b = local.indexOf('\n/**', a)
  assert.ok(a >= 0 && b > a)
  const reqs = [], sessions = []
  let rejectPrimary = false, requireLogin = false, signedCalls = 0, signedAvailable = false
  const fetch = async (request, init = {}) => {
    const url = typeof request === 'string' ? request : request.url
    assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
    if (url.includes('/s/player/')) return new Response(source)
    const body = JSON.parse(init.body)
    reqs.push({ url, body, headers: init.headers })
    const rejected = rejectPrimary && url.includes('/player') && body.context.client.clientVersion === SMART_TV_VERSION
    const playerData = requireLogin ? { playabilityStatus: { status: 'LOGIN_REQUIRED' } } : rejected ? { playabilityStatus: { status: 'ERROR' } } : structuredClone(response)
    return new Response(JSON.stringify(url.includes('/player') ? playerData : { contents: {} }))
  }
  const createInnertube = async opts => {
    const session = await Session.create({ client_type: opts.clientType, user_agent: opts.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: opts.fetchFunc })
    sessions.push(session); return { session }
  }
  const dir = 'src/renderer/helpers/player/tv-solver/'
  const [meriyahSolver, astringSolver, ejsSolver] = ['meriyah-6.1.4.min.txt', 'astring-1.9.0.min.txt', 'yt.solver.core.txt'].map(name => fs.readFileSync(dir + name, 'utf8'))
  const logs = []
  const context = vm.createContext({
    console: { warn: message => logs.push(message) },
    window: { ftElectron: { generateTvPoToken: async () => proof } }, fetch, AbortController, setTimeout, clearTimeout,
    withPlaybackTimeout, tvPlayerScriptUrl, timestampFromPlayer, createTvPlayer, applyTvProofToContext, directStreamQuality, isGoogleVideoDirect,
    SMART_TV_PROFILES, TV_REFRESH_STAGE: 100, TV_ANONYMOUS_STAGE: 101, ClientType, Constants, createInnertube,
    summarizeCandidate: kind => `[synthetic] ${kind} rejected`,
    createAuthenticatedTvPlayer: async client => {
      if (!signedAvailable) return null
      signedCalls++
      return { generation: 1, playerTube: { session: { context: { client }, actions: { execute: async (_path, body) => {
        assert.equal(body.serviceIntegrityDimensions.poToken, proof.poToken)
        return { data: structuredClone(response) }
      } } } } }
    },
    createPlayerRequestBody: (videoId, timestamp, poToken, client) => ({ videoId, playbackContext: { contentPlaybackContext: { signatureTimestamp: timestamp } }, serviceIntegrityDimensions: { poToken }, client }),
    createWatchNextRequestBody: videoId => ({ videoId }), Utils: { generateRandomString: () => 'cpn' }, meriyahSolver, astringSolver, ejsSolver,
    Platform: { shim: { eval: async data => JSON.parse(vm.runInNewContext(`JSON.stringify((function(){${data.output}})())`, { URL }, { timeout: 10000 })) } },
    YT: { VideoInfo: class { constructor(response, actions) { this.response = response; this.actions = actions; this.streaming_data = { formats: [] }; this.primary_info = {}; this.secondary_info = { owner: {}, metadata: { rows: [] } } } } },
    decipherFormats: async () => {}, accountSessionGeneration: 1, accountInnertube: null, getYouTubeAccountInnertube: async () => null, extractLocalContentDisclosures: () => null
  })
  vm.runInContext(local.slice(a, b), context)
  const result = await context.getSmartTvDirectInfo('abcdefghijk', false)
  assert.equal(result.selectedPlayer, 'tv-session'); assert.equal(result.smartNextStage, 100); assert.equal(result.poToken, undefined)
  const request = reqs[0]
  assert.equal(request.body.videoId, 'abcdefghijk'); assert.equal(request.body.cpn, 'cpn'); assert.equal(request.body.serviceIntegrityDimensions.poToken, proof.poToken)
  assert.equal(request.body.playbackContext.contentPlaybackContext.signatureTimestamp, 12345001)
  assert.equal(request.body.playbackContext.contentPlaybackContext.html5Preference, 'HTML5_PREF_WANTS')
  assert.equal(request.body.playbackContext.devicePlaybackCapabilities.supportXhr, false)
  assert.equal(request.body.context.client.clientName, 'TVHTML5'); assert.equal(request.body.context.client.clientVersion, SMART_TV_VERSION)
  assert.equal(request.body.context.client.visitorData, proof.visitorData); assert.equal(request.body.context.client.tvAppInfo.livingRoomPoTokenId, proof.livingRoomId)
  assert.equal(request.headers.get('x-youtube-client-version'), SMART_TV_VERSION); assert.equal(request.headers.get('x-goog-visitor-id'), proof.visitorData); assert.equal(request.headers.get('authorization'), null)
  const headers = Object.fromEntries(request.headers.entries()); configureInnertubeHeaders(headers, request.url); assert.equal(headers['User-Agent'], SMART_TV_USER_AGENT)
  assert.equal(reqs[1].body.context.client.clientName, 'WEB'); assert.equal(reqs[1].headers.get('authorization'), null)
  assert.equal(result.info.actions.session.player, sessions[1].player)
  const decoded = new URL(await sessions[1].player.decipher(response.streamingData.adaptiveFormats[0].url))
  assert.equal(decoded.searchParams.get('n'), 'cba'); assert.equal(decoded.searchParams.get('pot'), proof.poToken)
  const refresh = await context.getSmartTvDirectInfo('abcdefghijk', true)
  assert.equal(refresh.smartNextStage, 1)
  rejectPrimary = true
  const beforeSamsung = reqs.length
  const samsung = await context.getSmartTvDirectInfo('abcdefghijk', false)
  assert.equal(samsung.selectedPlayer, 'tv-samsung')
  const samsungRequest = reqs[beforeSamsung + 1]
  assert.equal(samsungRequest.body.context.client.clientVersion, SMART_TV_SAMSUNG_VERSION)
  assert.equal(samsungRequest.body.context.client.userAgent, SMART_TV_SAMSUNG_USER_AGENT)
  assert.equal(samsungRequest.body.context.client.osName, 'Tizen')
  assert.equal(samsungRequest.body.context.client.visitorData, proof.visitorData)
  assert.equal(samsungRequest.body.context.client.tvAppInfo.livingRoomPoTokenId, proof.livingRoomId)
  assert.equal(samsungRequest.body.serviceIntegrityDimensions.poToken, proof.poToken)
  assert.equal(samsungRequest.headers.get('x-youtube-client-version'), SMART_TV_SAMSUNG_VERSION)
  const samsungHeaders = Object.fromEntries(samsungRequest.headers.entries())
  configureInnertubeHeaders(samsungHeaders, samsungRequest.url)
  assert.equal(samsungHeaders['User-Agent'], SMART_TV_SAMSUNG_USER_AGENT)
  const samsungMedia = new URL(await samsung.info.actions.session.player.decipher(response.streamingData.adaptiveFormats[0].url))
  assert.equal(samsungMedia.searchParams.get('cver'), SMART_TV_SAMSUNG_VERSION)
  assert.equal(samsungMedia.searchParams.get('pot'), proof.poToken)
  rejectPrimary = false; requireLogin = true; signedAvailable = true
  const signed = await context.getSmartTvDirectInfo('abcdefghijk', false)
  assert.equal(signed.selectedPlayer, 'tv-session'); assert.equal(signed.smartNextStage, 101); assert.equal(signedCalls, 1)
  assert.equal(signed.info.actions.session.player.signature_timestamp, 12345001)
  requireLogin = false
  const VideoInfo = context.YT.VideoInfo
  let failedOnce = false
  context.YT.VideoInfo = class extends VideoInfo { constructor(...args) { if (!failedOnce) { failedOnce = true; throw Error('synthetic decoder failure') }; super(...args) } }
  const anonRecovery = await context.getSmartTvDirectInfo('abcdefghijk', false)
  assert.equal(anonRecovery.selectedPlayer, 'tv-session'); assert.equal(anonRecovery.smartNextStage, 1)
  assert.equal(signedCalls, 2, 'decode failure retries without another authenticated request')
  signedAvailable = false
  context.YT.VideoInfo = class { constructor() { this.primary_info = null } }
  assert.equal(await context.getSmartTvDirectInfo('abcdefghijk', false), null)
  assert.ok(logs.includes('[TV-Playback] stage=details; incomplete'))
  assert.doesNotMatch(logs.join('\n'), /session-proof|tv-visitor|living-id/)
  console.log('TV request, proof identity, solver, media URL and refresh wiring tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
