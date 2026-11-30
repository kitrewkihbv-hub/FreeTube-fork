// Synthetic request/decipher/DASH integration; not evidence of live playback.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { SMART_TV_DOWNGRADED_VERSION, SMART_TV_DOWNGRADED_USER_AGENT } = require('../src/main/smartTvIdentity.cjs')
const { normalizeDowngradedTvPlayerUrl } = require('../src/renderer/helpers/player/downgradedTvPlayer.cjs')
const { createDowngradedTvPlayer, timestampFromPlayer } = require('../src/renderer/helpers/player/tvPlayback.cjs')
const { directStreamQuality, isGoogleVideoDirect } = require('../src/renderer/helpers/player/directClientSelection.cjs')
const { withPlaybackTimeout } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const { configureInnertubeHeaders } = require('../src/main/innertubeRequestHeaders.cjs')
const dir = 'src/renderer/helpers/player/tv-solver/'
const [meriyahSolver, astringSolver, ejsSolver] = ['meriyah-6.1.4.min.txt', 'astring-1.9.0.min.txt', 'yt.solver.core.txt'].map(name => fs.readFileSync(dir + name, 'utf8'))
const script = `(function(){function Box(url,s,sig){this.v={};if(sig)this.v.s=sig} Box.prototype.set=function(k,v){this.v[k]=v}; Box.prototype.get=function(k){return this.v[k]}; Box.prototype.transform=function(){if(this.v.n)this.v.n=this.v.n.split('').reverse().join('');if(this.v.s)this.v.s=this.v.s.split('').reverse().join('')}; function Factory(url,s,sig){var box=new Box(url,s,sig);box.set("alr","yes");return box} var cfg={signatureTimestamp:20522}; }).call(this);`
const format = (audio) => ({ itag: audio ? 140 : 137, mimeType: audio ? 'audio/mp4; codecs="mp4a.40.2"' : 'video/mp4; codecs="avc1.4d401f"', bitrate: 1000, approxDurationMs: '120000', lastModified: '123456', initRange: { start: '0', end: '100' }, indexRange: { start: '101', end: '200' }, url: 'https://r1.googlevideo.com/videoplayback?n=abcdef&c=TVHTML5&cver=old&pot=unwanted', ...(audio ? { audioQuality: 'AUDIO_QUALITY_MEDIUM', audioSampleRate: '44100', audioChannels: 2 } : { qualityLabel: '1080p', width: 100, height: 100, fps: 30 }) })
const response = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'abcdefghijk', title: 'test', lengthSeconds: '120', isLive: false }, streamingData: { expiresInSeconds: '100', adaptiveFormats: [format(true), format(false)] } }
;(async () => {
  const { Session, ClientType, Constants, YT } = await import('youtubei.js')
  const local = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const a = local.indexOf('async function requestSmartTvCandidate('), b = local.indexOf('\n/**', a)
  assert.ok(a >= 0 && b > a)
  const requests = [], sessions = [], logs = []
  let discovery = 'https://www.youtube.com/s/player/hash/tv-player-ias.vflset/tv-player-ias.js', requireLogin = false, signedCalls = 0, signedAvailable = false
  const fetch = async (request, init = {}) => {
    const url = typeof request === 'string' ? request : request.url
    assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
    if (url.includes('/s/player/')) { requests.push({ url }); return new Response(script) }
    requests.push({ url, body: JSON.parse(init.body), headers: init.headers })
    return new Response(JSON.stringify(url.includes('/player') ? requireLogin ? { playabilityStatus: { status: 'LOGIN_REQUIRED' } } : structuredClone(response) : { contents: {} }))
  }
  const createInnertube = async opts => {
    const session = await Session.create({ client_type: opts.clientType, user_agent: opts.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: opts.fetchFunc })
    sessions.push(session); return { session }
  }
  const ctx = vm.createContext({
    window: { ftElectron: { discoverDowngradedTvPlayer: async () => discovery } }, fetch, AbortController, setTimeout, clearTimeout,
    normalizeDowngradedTvPlayerUrl, timestampFromPlayer, createDowngradedTvPlayer, directStreamQuality, isGoogleVideoDirect, withPlaybackTimeout,
    SMART_TV_DOWNGRADED_VERSION, SMART_TV_DOWNGRADED_USER_AGENT, TV_ANONYMOUS_STAGE: 101, ClientType, Constants, createInnertube,
    createPlayerRequestBody: (videoId, signatureTimestamp, poToken) => ({ videoId, playbackContext: { contentPlaybackContext: { signatureTimestamp } }, serviceIntegrityDimensions: { poToken } }),
    createWatchNextRequestBody: videoId => ({ videoId }), Utils: { generateRandomString: () => 'cpn' }, meriyahSolver, astringSolver, ejsSolver,
    Platform: { shim: { eval: async data => JSON.parse(vm.runInNewContext(`JSON.stringify((function(){${data.output}})())`, { URL }, { timeout: 10000 })) } },
    YT: { VideoInfo: class { constructor(responses, actions) { this.responses = responses; this.actions = actions; this.streaming_data = { formats: [] }; this.primary_info = {}; this.secondary_info = { owner: {}, metadata: { rows: [] } } } } },
    decipherFormats: async () => {}, accountSessionGeneration: 1, accountInnertube: null, getYouTubeAccountInnertube: async () => null, extractLocalContentDisclosures: () => null,
    summarizeCandidate: () => 'synthetic rejected',
    createAuthenticatedTvPlayer: async client => {
      if (!signedAvailable) return null
      signedCalls++
      return { generation: 1, playerTube: { session: { context: { client }, actions: { execute: async (_path, body) => {
        assert.equal(body.serviceIntegrityDimensions, undefined)
        return { data: structuredClone(response) }
      } } } } }
    }, console: { warn: message => logs.push(message) }
  })
  vm.runInContext(local.slice(a, b), ctx)
  const result = await ctx.getSmartDowngradedTvDirectInfo('abcdefghijk')
  assert.equal(result.selectedPlayer, 'tv-downgraded'); assert.equal(result.smartNextStage, 1)
  assert.equal(requests[0].url, discovery)
  const request = requests[1]
  assert.equal(request.body.context.client.clientName, 'TVHTML5')
  assert.equal(request.body.context.client.clientVersion, SMART_TV_DOWNGRADED_VERSION)
  assert.equal(request.body.context.client.userAgent, SMART_TV_DOWNGRADED_USER_AGENT)
  assert.equal(request.body.context.client.tvAppInfo, undefined)
  assert.equal(request.body.serviceIntegrityDimensions, undefined)
  assert.equal(request.body.playbackContext.contentPlaybackContext.signatureTimestamp, 20522)
  assert.equal(request.headers.get('authorization'), null)
  const headers = Object.fromEntries(request.headers.entries()); configureInnertubeHeaders(headers, request.url)
  assert.equal(headers['User-Agent'], SMART_TV_DOWNGRADED_USER_AGENT); assert.equal(headers.Referer, 'https://www.youtube.com/tv')
  const player = result.info.actions.session.player
  const media = new URL(await player.decipher(response.streamingData.adaptiveFormats[0].url))
  assert.equal(media.searchParams.get('n'), 'fedcba'); assert.equal(media.searchParams.get('cver'), SMART_TV_DOWNGRADED_VERSION); assert.equal(media.searchParams.has('pot'), false)
  const realSession = await Session.create({ client_type: ClientType.WEB, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false })
  realSession.player = player
  const info = new YT.VideoInfo([{ data: response }, { data: {} }], realSession.actions, 'cpn')
  const dash = await info.toDash()
  assert.match(dash, /n=fedcba/); assert.match(dash, /cver=5\.20260901/); assert.doesNotMatch(dash, /pot=/)
  const cipher = new URLSearchParams({ url: 'https://r1.googlevideo.com/videoplayback?n=abcdef&c=TVHTML5', s: 'xyz', sp: 'sig' }).toString()
  const cipherPlayer = await createDowngradedTvPlayer({ source: script, response: { streamingData: { adaptiveFormats: [{ signatureCipher: cipher }] } }, solve: input => JSON.parse(vm.runInNewContext(`${meriyahSolver}\n${astringSolver}\n${ejsSolver}\nJSON.stringify(jsc(${JSON.stringify(input)}))`, { URL }, { timeout: 10000 })) })
  const cipherMedia = new URL(await cipherPlayer.decipher(undefined, cipher))
  assert.equal(cipherMedia.searchParams.get('sig'), 'zyx'); assert.equal(cipherMedia.searchParams.get('n'), 'fedcba'); assert.equal(cipherMedia.searchParams.has('pot'), false)
  requireLogin = true; signedAvailable = true
  const signed = await ctx.getSmartDowngradedTvDirectInfo('abcdefghijk')
  assert.equal(signed.selectedPlayer, 'tv-downgraded'); assert.equal(signed.smartNextStage, 101); assert.equal(signedCalls, 1)
  requireLogin = false
  const VideoInfo = ctx.YT.VideoInfo
  let failedOnce = false
  ctx.YT.VideoInfo = class extends VideoInfo { constructor(...args) { if (!failedOnce) { failedOnce = true; throw Error('synthetic decoder failure') }; super(...args) } }
  const anonRecovery = await ctx.getSmartDowngradedTvDirectInfo('abcdefghijk')
  assert.equal(anonRecovery.selectedPlayer, 'tv-downgraded'); assert.equal(anonRecovery.smartNextStage, 1)
  assert.equal(signedCalls, 2, 'decode failure retries without another authenticated request')
  signedAvailable = false
  const before = requests.length
  discovery = 'https://attacker.invalid/s/player/hash/tv-player-ias.vflset/tv-player-ias.js'
  assert.equal(await ctx.getSmartDowngradedTvDirectInfo('abcdefghijk'), null)
  assert.equal(requests.length, before, 'do not fetch an untrusted IPC URL')
  assert.doesNotMatch(logs.join('\n'), /attacker|unwanted/)
  console.log('Downgraded TV request, timestamp, sandbox solver, DASH and media pairing tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
