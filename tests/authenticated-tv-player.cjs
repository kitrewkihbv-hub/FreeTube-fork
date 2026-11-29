// Test the real youtubei.js authenticated player serialization with fabricated
// credentials. No network, YouTube account or live playback is used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { withPlaybackTimeout } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const { SMART_TV_SAMSUNG_VERSION, SMART_TV_SAMSUNG_USER_AGENT } = require('../src/main/smartTvIdentity.cjs')
;(async () => {
  const { Session, ClientType } = await import('youtubei.js')
  const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
  const fa = source.indexOf('function createAccountFetch('), fb = source.indexOf('\n/**', fa)
  const a = source.indexOf('async function createAuthenticatedTvPlayer('), b = source.indexOf('async function getSmartTvDirectInfo(', a)
  assert.ok(fa >= 0 && fb > fa && a >= 0 && b > a)
  const requests = [], refreshes = []
  const old = { access_token: 'fake-old', refresh_token: 'fake-refresh', expiry_date: '2099-01-01T00:00:00.000Z' }
  const fresh = { ...old, access_token: 'fake-new' }
  const account = { session: { logged_in: true } }
  const ctx = vm.createContext({
    URL, Headers, AbortController, setTimeout, clearTimeout, ClientType, withPlaybackTimeout,
    accountSessionGeneration: 1, getYouTubeAccountInnertube: async () => account,
    ensureValidYouTubeAuth: async rejected => { refreshes.push(rejected); return rejected ? fresh : old },
    window: { ftElectron: { rejectYouTubeAccountToken: async () => { throw Error('must not reject valid credentials') } } },
    createInnertube: async options => ({ session: await Session.create({ client_type: options.clientType, user_agent: options.userAgent, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false, fetch: options.fetchFunc }) }),
    fetch: async (input, init) => {
      requests.push({ url: input.url, body: JSON.parse(init.body), authorization: init.headers.get('authorization'), credentials: init.credentials, redirect: init.redirect })
      return requests.length === 1 ? new Response('{}', { status: 401 }) : new Response('{"playabilityStatus":{"status":"OK"}}')
    }
  })
  vm.runInContext(source.slice(fa, fb) + '\n' + source.slice(a, b), ctx)
  const client = { clientName: 'TVHTML5', clientVersion: SMART_TV_SAMSUNG_VERSION, userAgent: SMART_TV_SAMSUNG_USER_AGENT, visitorData: 'synthetic-visitor', tvAppInfo: { livingRoomPoTokenId: 'synthetic-id' } }
  const auth = await ctx.createAuthenticatedTvPlayer(client)
  assert.ok(auth); assert.equal(auth.generation, 1)
  await auth.playerTube.session.actions.execute('/player', { videoId: 'abcdefghijk', serviceIntegrityDimensions: { poToken: 'synthetic-proof' } })
  assert.equal(requests.length, 2); assert.equal(requests[0].authorization, 'Bearer fake-old'); assert.equal(requests[1].authorization, 'Bearer fake-new')
  assert.equal(refreshes.at(-1), 'fake-old')
  for (const req of requests) {
    assert.equal(new URL(req.url).origin, 'https://www.youtube.com')
    assert.equal(new URL(req.url).pathname, '/youtubei/v1/player')
    assert.equal(req.credentials, 'omit'); assert.equal(req.redirect, 'error')
    assert.equal(req.body.context.client.clientVersion, SMART_TV_SAMSUNG_VERSION)
    assert.equal(req.body.context.client.visitorData, 'synthetic-visitor')
    assert.equal(req.body.context.client.tvAppInfo.livingRoomPoTokenId, 'synthetic-id')
    assert.equal(req.body.serviceIntegrityDimensions.poToken, 'synthetic-proof')
  }
  await assert.rejects(auth.playerTube.session.http.fetch(new URL('https://attacker.invalid/youtubei/v1/player')), /Untrusted/)
  assert.equal(requests.length, 2, 'no bearer leaves the fixed endpoint')
  ctx.accountSessionGeneration = 2
  await assert.rejects(auth.playerTube.session.actions.execute('/player', { videoId: 'abcdefghijk' }), /session changed/)
  assert.equal(requests.length, 2, 'sign-out stops further account requests')
  assert.equal(ctx.accountMayHelpPlayback({ data: { playabilityStatus: { status: 'LOGIN_REQUIRED' } } }), true)
  assert.equal(ctx.accountMayHelpPlayback({ data: { playabilityStatus: { status: 'UNPLAYABLE', reason: 'Sign in to confirm your age' } } }), true)
  assert.equal(ctx.accountMayHelpPlayback({ data: { playabilityStatus: { status: 'ERROR' } } }), false)
  account.session.logged_in = false
  assert.equal(await ctx.createAuthenticatedTvPlayer(client), null)
  console.log('Authenticated TV player endpoint confinement, refresh and account-generation tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
