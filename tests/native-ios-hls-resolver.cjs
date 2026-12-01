// Offline wire/selection tests for the unshipped one-request native HLS resolver.
const assert = require('node:assert/strict')
const { PLAYER_URL, IOS_VERSION, MAX_RESPONSE_BYTES, isTrustedHlsUrl, resolveNativeIosHls } = require('../src/main/nativeIosHlsResolver.cjs')
const id = 'abcdefghijk'
const url = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/123?signature=fake'
const response = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
const playable = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id }, streamingData: { hlsManifestUrl: url } }

async function test() {
  assert.equal(isTrustedHlsUrl(url), true)
  for (const bad of [
    '', 'http://manifest.googlevideo.com/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com.evil.test/api/manifest/hls_playlist/x',
    'https://u@manifest.googlevideo.com/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com:444/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com/api/manifest/hls_playlist/x#fragment',
    'https://manifest.googlevideo.com/other', 'https://www.youtube.com/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com/api/manifest/hls_playlist/x'.padEnd(16001, 'x')
  ]) assert.equal(isTrustedHlsUrl(bad), false)
  let requests = []
  let result = await resolveNativeIosHls(id, { osVersion: '15.6.1', fetch: async (url, init) => { requests.push({ url, init }); return response(playable) } })
  assert.equal(result.manifestUrl, url)
  assert.deepEqual(result.metadata, { title: '', author: '', channelId: '', duration: 0, familySafe: null, live: false })
  const detailsResult = await resolveNativeIosHls(id, { fetch: async () => response({ ...playable,
    videoDetails: { videoId: id, title: 't'.repeat(600), author: 'Example', channelId: 'bad/secret', lengthSeconds: '123', isLiveContent: true },
    microformat: { playerMicroformatRenderer: { isFamilySafe: true } }
  }) })
  assert.deepEqual(detailsResult.metadata, { title: 't'.repeat(500), author: 'Example', channelId: '', duration: 123, familySafe: true, live: true })
  assert.equal(requests.length, 1, 'a single request, no source cycling')
  assert.equal(requests[0].url, PLAYER_URL)
  assert.equal(new URL(PLAYER_URL).origin, 'https://youtubei.googleapis.com')
  assert.equal(new URL(PLAYER_URL).pathname, '/youtubei/v1/player')
  const { init } = requests[0]
  assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit')
  assert.equal(init.headers.Authorization, undefined); assert.equal(init.headers.Cookie, undefined)
  assert.equal(init.headers['X-YouTube-Client-Name'], '5'); assert.equal(init.headers['X-YouTube-Client-Version'], IOS_VERSION)
  assert.match(init.headers['User-Agent'], /CPU iOS 15_6_1/)
  const body = JSON.parse(init.body)
  assert.equal(body.videoId, id); assert.equal(body.context.client.clientName, 'iOS')
  assert.equal(body.context.client.clientVersion, IOS_VERSION); assert.equal(body.context.client.osVersion, '15.6.1')
  assert.equal(body.serviceIntegrityDimensions, undefined)
  for (const [value, code] of [
    [{ ...playable, playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'SECRET URL OR TOKEN' } }, 'playability-not-ok'],
    [{ ...playable, videoDetails: { videoId: 'other' } }, 'video-mismatch'],
    [{ ...playable, streamingData: { hlsManifestUrl: 'https://attacker.invalid/stream' } }, 'hls-untrusted'],
    [{ ...playable, streamingData: { adaptiveFormats: [{ url }] } }, 'hls-missing']
  ]) {
    requests = []
    await assert.rejects(resolveNativeIosHls(id, { fetch: async (...args) => { requests.push(args); return response(value) } }), error => error.code === code && !error.message.includes('SECRET'))
    assert.equal(requests.length, 1, 'unavailable does not cycle sources')
  }
  await assert.rejects(resolveNativeIosHls('bad', { fetch: async () => { throw Error('should not send') } }), error => error.code === 'invalid-video')
  await assert.rejects(resolveNativeIosHls(id, { osVersion: 'bad', fetch: async () => {} }), error => error.code === 'invalid-input')
  await assert.rejects(resolveNativeIosHls(id, { fetch: async () => new Response('SECRET', { status: 403 }) }), error => error.code === 'request-failed' && !error.message.includes('SECRET'))
  await assert.rejects(resolveNativeIosHls(id, { fetch: async () => { throw Error('https://secret.invalid/token') } }), error => error.code === 'request-failed' && !error.message.includes('secret'))
  await assert.rejects(resolveNativeIosHls(id, { fetch: async () => new Response('x', { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }) }), error => error.code === 'response-too-large')
  await assert.rejects(resolveNativeIosHls(id, { fetch: async () => new Response('x'.repeat(MAX_RESPONSE_BYTES + 1)) }), error => error.code === 'response-too-large')
  await assert.rejects(resolveNativeIosHls(id, { fetch: async () => new Response('not JSON') }), error => error.code === 'invalid-response')
  let signal
  await assert.rejects(resolveNativeIosHls(id, { timeoutMs: 15, fetch: async (_url, init) => { signal = init.signal; return new Promise(() => {}) } }), error => error.code === 'timeout')
  assert.equal(signal.aborted, true)
  const controller = new AbortController()
  const pending = resolveNativeIosHls(id, { signal: controller.signal, fetch: async () => new Promise(() => {}) })
  controller.abort()
  await assert.rejects(pending, error => error.code === 'cancelled')
  console.log('Single-request native iOS HLS resolver wire, trust, cancellation and no-cycling tests passed (offline)')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
