// Offline tests only: fabricated credentials and youtubei.js request serialization.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { isBotVerificationResponse, isUsableAuthenticatedWebSabr } = require('../src/renderer/helpers/player/authenticatedWebFallback.cjs')
const { observeWebPlayerRequest } = require('../src/renderer/helpers/player/playbackDiagnostics.cjs')
const { withPlaybackTimeout } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const id = 'video123456'
const proof = 'fake-proof'
const visitor = 'fake-visitor'
const reason = 'Sign in to confirm you’re not a bot'
const valid = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id }, streamingData: { serverAbrStreamingUrl: 'https://r1.googlevideo.com/videoplayback?sabr=1', adaptiveFormats: [{ mimeType: 'audio/mp4' }, { mimeType: 'video/mp4' }] }, playerConfig: { mediaCommonConfig: { mediaUstreamerRequestConfig: { videoPlaybackUstreamerConfig: 'fake-config' } } } }

async function run() {
  assert.equal(isBotVerificationResponse({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason } }), true)
  assert.equal(isBotVerificationResponse({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' } }), false)
  assert.equal(isUsableAuthenticatedWebSabr(valid, id), true)
  for (const bad of [
    { ...valid, videoDetails: { videoId: 'other' } },
    { ...valid, videoDetails: { videoId: id, isLive: true } },
    { ...valid, streamingData: { ...valid.streamingData, serverAbrStreamingUrl: 'https://googlevideo.com.evil.test/videoplayback' } },
    { ...valid, streamingData: { ...valid.streamingData, serverAbrStreamingUrl: 'http://r1.googlevideo.com/videoplayback' } },
    { ...valid, streamingData: { ...valid.streamingData, adaptiveFormats: [{ mimeType: 'video/mp4' }] } },
    { ...valid, playerConfig: {} }
  ]) assert.equal(isUsableAuthenticatedWebSabr(bad, id), false)

  const { Session, ClientType } = await import('youtubei.js')
  const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const start = source.indexOf('async function requestAuthenticatedWebPlayer(')
  const end = source.indexOf('\n/**', start)
  assert.ok(start > 0 && end > start)
  const requests = []
  let playerFetch, mockResponse = valid, onFetch = () => {}, onCreate = async () => {}, authCalls = 0
  const tokens = { access_token: 'fake-access', refresh_token: 'fake-refresh', expiry_date: '2099-01-01T00:00:00.000Z' }
  const account = { session: { logged_in: true } }
  const ctx = vm.createContext({
    URL, Headers, AbortController, navigator: { userAgent: 'test' }, ClientType, withPlaybackTimeout, observeWebPlayerRequest,
    accountSessionGeneration: 3, deepCopy: value => JSON.parse(JSON.stringify(value)),
    ensureValidYouTubeAuth: async () => { authCalls++; return tokens },
    createInnertube: async opts => { playerFetch = opts.fetchFunc; await onCreate(playerFetch); return { session: await Session.create({ client_type: opts.clientType, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: opts.fetchFunc }) } },
    fetch: async (input, init) => {
      requests.push({ url: input.url, init, body: JSON.parse(init.body) }); onFetch()
      return new Response(JSON.stringify(mockResponse), { status: mockResponse === null ? 401 : 200 })
    }
  })
  vm.runInContext(source.slice(start, end), ctx)
  const template = await Session.create({ client_type: ClientType.WEB, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false })
  template.context.client.visitorData = visitor
  const body = { videoId: id, client: 'WEB', serviceIntegrityDimensions: { poToken: proof } }
  const call = () => ctx.requestAuthenticatedWebPlayer(account, 3, template.context, body, visitor, proof)
  onCreate = async restricted => {
    for (const url of ['https://attacker.invalid/youtubei/v1/player', 'https://www.youtube.com/youtubei/v1/next', 'https://www.youtube.com.evil.test/youtubei/v1/player', 'https://user@www.youtube.com/youtubei/v1/player']) {
      await assert.rejects(restricted({ url }, { headers: new Headers({ authorization: 'Bearer fake-access' }) }), /Untrusted/)
    }
    assert.equal(requests.length, 0, 'untrusted URLs never receive the bearer')
  }
  const result = await call()
  onCreate = async () => {}
  assert.equal(result.candidate.data.videoDetails.videoId, id)
  assert.equal(result.observation.visitorMatch, true); assert.equal(result.observation.tokenMatch, true)
  assert.equal(requests.length, 1)
  const req = requests[0]
  assert.equal(new URL(req.url).origin, 'https://www.youtube.com'); assert.equal(new URL(req.url).pathname, '/youtubei/v1/player')
  assert.equal(req.init.headers.get('authorization'), 'Bearer fake-access')
  assert.equal(req.init.headers.get('cookie'), null); assert.equal(req.init.credentials, 'omit'); assert.equal(req.init.redirect, 'error')
  assert.equal(req.body.context.client.visitorData, visitor); assert.equal(req.body.serviceIntegrityDimensions.poToken, proof)
  await assert.rejects(playerFetch({ url: 'https://attacker.invalid/youtubei/v1/player' }, { headers: new Headers({ authorization: 'Bearer fake-access' }) }), /Untrusted/)
  assert.equal(requests.length, 1)
  mockResponse = null
  await assert.rejects(call())
  assert.equal(requests.length, 2); assert.equal(authCalls, 2, '401 does not trigger account-token invalidation or retry')
  mockResponse = valid; onFetch = () => { ctx.accountSessionGeneration++ }
  await assert.rejects(call(), /session changed/i)
  assert.equal(requests.length, 3)
  assert.equal(await call(), null, 'signed-out generation sends nothing')
  assert.equal(requests.length, 3)
  ctx.accountSessionGeneration = 3; onFetch = () => {}
  await assert.rejects(ctx.requestAuthenticatedWebPlayer(account, 3, template.context, body, 'wrong-visitor', proof), /proof pair/i)
  assert.equal(requests.length, 3, 'proof mismatch fails before network')
  account.session.logged_in = false
  assert.equal(await call(), null)
  account.session.logged_in = true
  let finishAuth
  ctx.ensureValidYouTubeAuth = () => new Promise(resolve => { finishAuth = resolve })
  ctx.withPlaybackTimeout = work => withPlaybackTimeout(work, 15)
  await assert.rejects(call(), /timed out/i)
  finishAuth(tokens)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 3, 'a late auth result cannot send after timeout')
  console.log('Authenticated Web fallback gating, serialization and account confinement tests passed (offline)')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
