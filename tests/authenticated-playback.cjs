// Offline contract tests: real youtubei.js HTTP auth and MacTube's player selection.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { selectDirectClient, isTrustedYouTubeManifest } = require('../src/renderer/helpers/player/directClientSelection.cjs')
const { isBotVerificationResponse, isUsableAuthenticatedWebSabr } = require('../src/renderer/helpers/player/authenticatedWebFallback.cjs')


async function testFreshChallenge() {
  const source = fs.readFileSync('src/botGuardScript.js', 'utf8').replace(/^import .*$/gm, '').replace('export default async function (', 'async function mint(')
  const requests = []
  const challenge = { bgChallenge: { interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: 'https://example.com/vm' }, program: 'new-program', globalName: 'bg' } }
  const context = vm.createContext({
    window: {},
    fetch: async (url, options) => {
      requests.push({ url, options })
      if (url.includes('/att/get')) return { ok: true, json: async () => challenge }
      if (url === 'https://example.com/vm') return { ok: true, text: async () => 'window.loaded = true' }
      return { ok: true, json: async () => ['integrity'] }
    },
    BotGuardClient: { create: async options => {
      assert.equal(options.program, 'new-program')
      return { snapshot: async () => 'snapshot' }
    } },
    WebPoMinter: { create: async () => ({ mintAsWebsafeString: async id => { assert.equal(id, 'video123456'); return 'proof' } }) },
    buildURL: () => 'https://example.com/integrity', GOOG_API_KEY: 'test'
  })
  vm.runInContext(source, context)
  let webContext = { client: { visitorData: 'fresh-visitor', clientVersion: '1' } }
  const attestation = { T: 'attestation', R: { bgChallenge: { interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: 'https://example.com/old' }, program: 'old' } } }
  assert.equal(await context.mint('video123456', webContext, attestation, {}, true), 'proof')
  assert.equal(requests.length, 3)
  assert.equal(requests[0].options.headers['X-Goog-Visitor-Id'], 'fresh-visitor')
  assert.equal(JSON.parse(requests[0].options.body).context.client.visitorData, 'fresh-visitor')
  assert.equal(requests[1].url, 'https://example.com/vm', 'fresh challenge is used instead of embedded challenge')
  context.WebPoMinter.create = async () => ({ mintAsWebsafeString: async () => '' })
  await assert.rejects(context.mint('video123456', webContext, attestation, {}, true), /empty proof token/)
}


async function testRealWire() {
  const { Session, ClientType, Constants } = await import('youtubei.js')
  const { observeWebPlayerRequest, summarizeCandidate, summarizeRequestFailure } = require('../src/renderer/helpers/player/playbackDiagnostics.cjs')
  const local = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const extract = start => {
    const a = local.indexOf(start), b = local.indexOf('\n/**', a)
    assert.ok(a >= 0 && b > a)
    return local.slice(a, b)
  }
  const ctx = vm.createContext({ Session, Constants, ClientType, createInnertube: async options => ({ session: await Session.create({ client_type: options.clientType, user_agent: options.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: options.fetchFunc }) }) })
  vm.runInContext(extract('function createPlayerRequestBody(') + '\n' + extract('async function createAndroidVrVideoSession('), ctx)
  const requests = []
  const mockFetch = async (request, init) => {
    requests.push({ url: request.url, headers: init.headers, body: init.body && JSON.parse(init.body), redirect: init.redirect, observation: observeWebPlayerRequest(init, 'challenge-visitor', 'video-proof') })
    return new Response('{}', { status: 200 })
  }
  const web = await Session.create({ client_type: ClientType.WEB, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: mockFetch })
  web.context.client.visitorData = 'challenge-visitor'
  await web.actions.execute('/player', ctx.createPlayerRequestBody('video123456', 42, 'video-proof', 'WEB'))
  assert.equal(requests[0].body.context.client.clientName, 'WEB')
  assert.equal(requests[0].body.context.client.visitorData, 'challenge-visitor')
  assert.equal(requests[0].headers.get('x-goog-visitor-id'), 'challenge-visitor')
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.equal(requests[0].body.serviceIntegrityDimensions.poToken, 'video-proof')
  assert.deepEqual(requests[0].observation, { visitorMatch: true, tokenMatch: true })
  const init = { headers: requests[0].headers, body: JSON.stringify(requests[0].body) }
  assert.equal(observeWebPlayerRequest(init, 'other', 'video-proof').visitorMatch, false)
  assert.equal(observeWebPlayerRequest(init, 'challenge-visitor', 'other').tokenMatch, false)
  assert.equal(observeWebPlayerRequest({ body: 'bad' }, 'v', 'p'), null)
  const vr = await ctx.createAndroidVrVideoSession('challenge-visitor', 'video-proof', mockFetch)
  await vr.actions.execute('/player', ctx.createPlayerRequestBody('video123456', 42, vr.po_token, 'ANDROID_VR'))
  assert.equal(requests[1].body.context.client.clientName, 'ANDROID_VR')
  assert.equal(requests[1].body.context.client.visitorData, 'challenge-visitor')
  assert.equal(requests[1].headers.get('authorization'), null)
  assert.equal(requests[1].observation, null)
  const tv = await Session.create({ client_type: ClientType.TV, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: mockFetch })
  await tv.signIn({ access_token: 'tv-bearer', refresh_token: 'refresh', expiry_date: '2099-01-01T00:00:00.000Z' })
  const trackerCode = fs.readFileSync('src/renderer/helpers/api/youtubeWatchTracker.js', 'utf8').replace('export function', 'function')
  const trackerCtx = vm.createContext({ URL }); vm.runInContext(trackerCode, trackerCtx)
  let time = 100000
  const tracker = trackerCtx.createYouTubeWatchTracker({ session: tv, cpn: 'cpn', isActive: () => true, now: () => time, tracking: {
    videostatsPlaybackUrl: { baseUrl: 'https://s.youtube.com/api/stats/playback?video=video123456' },
    videostatsWatchtimeUrl: { baseUrl: 'https://s.youtube.com/api/stats/watchtime?video=video123456' }
  } })
  await tracker.update(1); time += 45000; await tracker.update(5)
  for (const item of requests.slice(2)) {
    assert.equal(item.headers.get('authorization'), 'Bearer tv-bearer')
    assert.equal(item.redirect, 'error')
  }
  assert.equal(requests.length, 4)
  const diagnostic = summarizeCandidate('ios', { data: { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'secret proof-123 https://example.com/token', errorCode: 'secret' } } }, 'video123456', ['proof-123'])
  assert.match(diagnostic, /status=LOGIN_REQUIRED/)
  assert.doesNotMatch(diagnostic, /proof-123|https:|secret/)
  assert.match(summarizeRequestFailure('ios', Error('request https://secret status code 403')), /HTTP 403/)
  assert.doesNotMatch(summarizeRequestFailure('ios', Error('request https://secret status code 403')), /https:/)
}

async function testSelection({ enableSabr = true, ios = null, vr = null, stage = 0, missingVisitor = false, emptyProof = false, webStatus = 'OK', webReason = '', signedWeb = null, signedError = false, invalidate = false, mismatch = false, unknown = false, timeoutAt = 0, smartProof = false } = {}) {
  const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const extract = start => { const a = source.indexOf(start), b = source.indexOf('\n/**', a); assert.ok(a >= 0 && b > a); return source.slice(a, b).replace('export async function', 'async function') }
  const { observeWebPlayerRequest, summarizeCandidate, summarizeRequestFailure } = require('../src/renderer/helpers/player/playbackDiagnostics.cjs')
  const events = [], logs = [], trackerArgs = [], progress = []
  let timedStep = 0
  const tracking = { videostatsPlaybackUrl: { baseUrl: 'https://www.youtube.com/api/stats/playback' } }
  const webResponse = { playabilityStatus: { status: webStatus, reason: webReason }, videoDetails: { videoId: 'video123456' }, streamingData: { formats: [] }, playbackTracking: tracking }
  const staleHtml = { ...webResponse, marker: 'stale HTML' }
  const webContext = { client: { clientName: 'WEB', clientVersion: '1', visitorData: missingVisitor ? '' : 'challenge-visitor' } }
  const account = { session: { logged_in: true, actions: { execute: async () => { throw Error('account player prohibited') } } } }
  let context
  const makeSession = (kind, value, visitor, token) => ({ context: { client: { clientName: kind === 'ios' ? 'iOS' : 'ANDROID_VR', clientVersion: '1', visitorData: visitor } }, actions: { execute: async (_path, body) => {
    events.push(kind); assert.equal(body.serviceIntegrityDimensions.poToken, token); assert.equal(visitor, 'page-visitor')
    if (value instanceof Error) throw value
    return { data: value }
  } } })
  class VideoInfo {
    constructor([player, next]) {
      this.player = player.data; this.next = next.data
      this.playability_status = player.data.playabilityStatus; this.has_trailer = false
      this.getTrailerInfo = () => ({}); this.basic_info = {}; this.streaming_data = { formats: [], adaptive_formats: [] }
    }
  }
  context = vm.createContext({
    process: { env: { IS_ELECTRON: true } }, accountSessionGeneration: 0, accountInnertube: account,
    getYouTubeAccountInnertube: async () => account,
    getWatchHTMLWatchPage: async (_id, fetchFunc) => ({ session: { context: webContext, actions: { execute: async (path, body) => {
      assert.equal(path, '/player'); events.push('web'); assert.equal(body.client, 'WEB'); assert.equal(body.serviceIntegrityDimensions.poToken, 'proof-for-secret')
      if (smartProof) { assert.equal(webContext.client.clientVersion, 'homepage-version'); assert.equal(webContext.client.clientName, 'WEB') }
      if (invalidate) vm.runInContext('accountSessionGeneration++', context)
      if (!unknown) await fetchFunc({ url: 'https://www.youtube.com/youtubei/v1/player' }, { headers: new Headers({ 'x-goog-visitor-id': mismatch ? 'other' : 'page-visitor' }), body: JSON.stringify({ context: { client: { clientName: 'WEB', visitorData: 'page-visitor' } }, serviceIntegrityDimensions: { poToken: 'proof-for-secret' } }) })
      return { data: webResponse }
    } } }, playerResponse: staleHtml, nextResponse: { metadata: 'next' }, initialAttestationData: {}, ytConfig: {}, playerId: 'player' }),
    window: { ftElectron: { generatePoToken: async (_id, raw, _att, _config) => { events.push('mint'); assert.equal(JSON.parse(raw).client.visitorData, 'challenge-visitor'); return emptyProof ? { poToken: '', visitorData: 'page-visitor' } : smartProof ? { poToken: 'proof-for-secret', visitorData: 'page-visitor', source: 'smarttube-homepage', webClient: { clientName: 'WEB', clientVersion: 'homepage-version', visitorData: 'page-visitor' } } : { poToken: 'proof-for-secret', visitorData: 'page-visitor', source: 'youtube-page' } } } },
    selectDirectClient, isTrustedYouTubeManifest, observeWebPlayerRequest, summarizeCandidate, summarizeRequestFailure,
    isBotVerificationResponse, isUsableAuthenticatedWebSabr,
    requestAuthenticatedWebPlayer: async (_account, _generation, _context, body, visitor, token) => {
      events.push('signed-web'); assert.equal(visitor, 'page-visitor'); assert.equal(body.serviceIntegrityDimensions.poToken, token)
      if (signedError) throw Error('SECRET_URL')
      return { candidate: { data: signedWeb }, observation: { visitorMatch: true, tokenMatch: true } }
    },
    withPlaybackTimeout: async (work) => { timedStep++; if (timedStep === timeoutAt) throw new Error('Playback request timed out.'); return work() },
    createIosVideoSession: async (visitor, token) => makeSession('ios', ios, visitor, token),
    createAndroidVrVideoSession: async (visitor, token) => makeSession('vr', vr, visitor, token),
    Player: { create: async () => ({ signature_timestamp: 42, decipher: async url => url }) }, PlayerCache: class {}, UniversalCache: class {},
    YT: { VideoInfo }, Utils: { generateRandomString: () => 'cpn' }, deepCopy: x => JSON.parse(JSON.stringify(x)),
    Constants: { CLIENT_NAME_IDS: { WEB: '1', ANDROID_VR: '28', iOS: '5' } },
    extractTotalAdTimeMilliseconds: () => 0, extractLocalContentDisclosures: () => null,
    createYouTubeWatchTracker: args => { trackerArgs.push(args); return { update() {} } },
    decipherFormats: async () => {}, decipherManifestUrl: async url => url,
    console: { warn: (...args) => logs.push(args.join(' ')) }, Date, Response, AbortController, fetch: async (_input, init) => { assert.equal(init.credentials, 'omit'); return new Response('{}') },
  })
  vm.runInContext([extract('function createPlayerRequestBody('), extract('function createWatchNextRequestBody('), extract('export async function getLocalVideoInfo(')].join('\n'), context)
  const promise = context.getLocalVideoInfo('video123456', { playerFallbackStage: stage, enableSabr, onProgress: key => progress.push(key) })
  if (timeoutAt === 2) { await assert.rejects(promise, /timed out during page/); assert.deepEqual(progress, ['web', 'web-account', 'web-page']); return }
  if (timeoutAt === 3) { await assert.rejects(promise, /timed out during script/); return }
  if (timeoutAt === 4) { await assert.rejects(promise, /proof generation timed out/); return }
  if (timeoutAt === 5) { await assert.rejects(promise, /timed out during response/); return }
  if (timeoutAt === 6) { await assert.rejects(promise, /timed out during formats/); return }
  if (emptyProof || missingVisitor) { await assert.rejects(promise, emptyProof ? /proof token generation failed/ : /visitor ID/); assert.ok(!events.includes('web')); return }
  if (mismatch || unknown) { await assert.rejects(promise, /Unable to verify/); return }
  const result = await promise
  assert.equal(events[0], 'mint')
  const direct = value => value?.playabilityStatus?.status === 'OK' && value.streamingData?.adaptiveFormats?.length === 2
  const selected = !smartProof && !enableSabr && stage < 1 && direct(ios) ? 'ios' : !smartProof && !enableSabr && stage < 2 && direct(vr) ? 'vr' : 'web'
  const shouldAttemptSigned = selected === 'web' && enableSabr && !invalidate && timeoutAt !== 1 && isBotVerificationResponse(webResponse)
  assert.equal(events.includes('signed-web'), shouldAttemptSigned)
  const acceptedSigned = shouldAttemptSigned && !signedError && isUsableAuthenticatedWebSabr(signedWeb, 'video123456')
  assert.equal(result.info.player, selected === 'ios' ? ios : selected === 'vr' ? vr : acceptedSigned ? signedWeb : webResponse)
  assert.equal(result.info.next.metadata, 'next')
  if (webStatus !== 'LOGIN_REQUIRED' || selected !== 'web' || acceptedSigned) {
    assert.equal(result.poToken, 'proof-for-secret')
    assert.equal(trackerArgs.length, invalidate || timeoutAt === 1 ? 0 : 1)
    if (trackerArgs.length) assert.equal(trackerArgs[0].session, account.session)
  }
  assert.ok(!logs.join(' ').includes('challenge-visitor')); assert.ok(!logs.join(' ').includes('page-visitor'))
  assert.ok(!logs.join(' ').includes('proof-for-secret'))
  if (selected === 'web') assert.ok(logs.some(line => line.includes('visitorData match: true')))
}

;(async () => {
  await testFreshChallenge(); await testRealWire()
  for (const timeoutAt of [1, 2, 3, 4, 5, 6]) await testSelection({ timeoutAt })
  const direct = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'video123456' }, streamingData: { adaptiveFormats: ['audio', 'video'].map(kind => ({ mimeType: `${kind}/mp4`, url: 'https://r1.googlevideo.com/videoplayback', initRange: {}, indexRange: {} })) } }
  await testSelection(); await testSelection({ smartProof: true }); await testSelection({ smartProof: true, enableSabr: false, ios: direct, vr: direct }); await testSelection({ mismatch: true }); await testSelection({ unknown: true }); await testSelection({ invalidate: true }); await testSelection({ webStatus: 'LOGIN_REQUIRED' })
  const reason = 'Sign in to confirm you’re not a bot'
  const signedWeb = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'video123456' }, streamingData: { serverAbrStreamingUrl: 'https://r1.googlevideo.com/videoplayback', adaptiveFormats: [{ mimeType: 'audio/mp4' }, { mimeType: 'video/mp4' }] }, playerConfig: { mediaCommonConfig: { mediaUstreamerRequestConfig: { videoPlaybackUstreamerConfig: 'synthetic-config' } } } }
  await testSelection({ webStatus: 'LOGIN_REQUIRED', webReason: reason, signedWeb })
  await testSelection({ webStatus: 'LOGIN_REQUIRED', webReason: reason, signedError: true })
  await testSelection({ webStatus: 'LOGIN_REQUIRED', webReason: reason, signedWeb: { ...signedWeb, videoDetails: { videoId: 'wrong' } } })
  await testSelection({ webStatus: 'LOGIN_REQUIRED', webReason: reason, signedWeb, enableSabr: false })
  await testSelection({ webStatus: 'LOGIN_REQUIRED', webReason: 'Sign in to confirm your age', signedWeb })
  await testSelection({ missingVisitor: true }); await testSelection({ emptyProof: true })
  await testSelection({ enableSabr: false, ios: direct, vr: direct })
  await testSelection({ enableSabr: false, ios: new Error('offline'), vr: direct })
  await testSelection({ enableSabr: false, ios: direct, vr: direct, stage: 1 })
  await testSelection({ enableSabr: false, ios: direct, vr: direct, stage: 2 })
  console.log('Web proof pairing, anonymous client selection, and account watch reporting tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
