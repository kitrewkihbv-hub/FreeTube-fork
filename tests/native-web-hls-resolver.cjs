// Offline WebKit HLS coordinator contract, synthetic responses only.
const assert = require('node:assert/strict')
const { resolveWebKitHls, playerScriptUrl } = require('../src/main/nativeWebHlsResolver.cjs')
const id = 'abcdefghijk', playerId = 'deadbeef'
const manifestUrl = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic?signature=fake'
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com/api/manifest/hls_variant/n/abcdef/x\n'
const extract = async () => ({ manifestUrl, playerId })
const solve = async input => {
  assert.deepEqual(input.requests, [{ type: 'n', challenges: ['abcdef'] }])
  assert.equal(input.player, 'synthetic player')
  return { type: 'result', responses: [{ type: 'result', data: { abcdef: 'fedcba' } }] }
}
async function test() {
  assert.equal(playerScriptUrl(playerId), 'https://www.youtube.com/s/player/deadbeef/player_es6.vflset/en_US/base.js')
  for (const bad of ['../evil', 'DEADBEEF', 'deadbeef?x', 'deadbeef/../../', '', null, 'a'.repeat(17)]) assert.equal(playerScriptUrl(bad), null)
  let requests = [], extracted = 0
  const fetch = async (url, init) => {
    requests.push({ url, init })
    return new Response(url === manifestUrl ? master : 'synthetic player')
  }
  const result = await resolveWebKitHls(id, { extract: async (...args) => { extracted++; assert.equal(args[0], id); return extract() }, fetch, solve })
  assert.deepEqual(result, { status: 'source-ready', manifestUrl, mapping: { unsolved: 'abcdef', solved: 'fedcba' } })
  assert.equal(extracted, 1); assert.equal(requests.length, 2)
  assert.equal(requests[0].url, manifestUrl); assert.equal(requests[1].url, playerScriptUrl(playerId))
  for (const { init } of requests) {
    assert.equal(init.method, 'GET'); assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, undefined); assert.equal(init.headers.Cookie, undefined)
  }
  assert.equal(requests[1].init.headers.Origin, undefined); assert.equal(requests[1].init.headers.Referer, undefined)
  requests = []
  const noN = await resolveWebKitHls(id, { extract, fetch: async (...args) => { requests.push(args); return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/no-n/variant\n') }, solve })
  assert.deepEqual(noN, { status: 'source-ready', manifestUrl, mapping: null }); assert.equal(requests.length, 1, 'no unnecessary player JS request')
  requests = []
  assert.deepEqual(await resolveWebKitHls(id, { extract: async () => ({ manifestUrl: 'https://attacker.invalid/secret', playerId }), fetch, solve }), { status: 'invalid-manifest' })
  assert.equal(requests.length, 0)
  assert.deepEqual(await resolveWebKitHls(id, { extract: async () => ({ manifestUrl, playerId: '../evil' }), fetch, solve }), { status: 'player-id-unavailable' })
  assert.equal(requests.length, 1, 'unsafe player id is never fetched')
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async () => new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://attacker.invalid/n/abcdef/x'), solve }), { status: 'invalid-playlist' })
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async () => new Response('x', { status: 403 }), solve }), { status: 'network-failed' })
  for (const badResponse of [
    { ok: true, redirected: true },
    { ok: true, url: 'https://attacker.invalid/redirect-target' }
  ]) assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async () => badResponse, solve }), { status: 'network-failed' })
  let solverCalled = false
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async url => url === manifestUrl ? new Response(master) : { ok: true, redirected: true }, solve: async () => { solverCalled = true } }), { status: 'network-failed' })
  assert.equal(solverCalled, false, 'redirected player script is never executed')
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async () => { throw Error('https://secret.invalid/token') }, solve }), { status: 'network-failed' })
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch: async () => new Response('x', { headers: { 'content-length': '1048577' } }), solve }), { status: 'response-too-large' })
  assert.deepEqual(await resolveWebKitHls(id, { extract, fetch, solve: async () => { throw Error('secret') } }), { status: 'solver-failed' })
  assert.deepEqual(await resolveWebKitHls('bad', { extract, fetch, solve }), { status: 'invalid-input' })
  let signalSeen
  const timeout = await resolveWebKitHls(id, { extract: async (_id, options) => { signalSeen = options.signal; return new Promise(() => {}) }, fetch, solve, timeoutMs: 10 })
  assert.deepEqual(timeout, { status: 'timeout' }); assert.equal(signalSeen.aborted, true)
  const controller = new AbortController()
  let finishExtract
  requests = []
  const pending = resolveWebKitHls(id, { extract: async () => new Promise(resolve => { finishExtract = resolve }), fetch, solve, signal: controller.signal })
  controller.abort(); assert.deepEqual(await pending, { status: 'cancelled' })
  finishExtract({ manifestUrl, playerId }); await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 0, 'late extraction cannot start network after cancellation')
  let streamPulled, bodyCancelled = false, count = 0
  const pulled = new Promise(resolve => { streamPulled = resolve })
  const abortStream = new AbortController()
  const stalled = resolveWebKitHls(id, { extract, solve, signal: abortStream.signal, fetch: async () => {
    count++
    return new Response(new ReadableStream({
      pull() { streamPulled(); return new Promise(() => {}) },
      cancel() { bodyCancelled = true }
    }, { highWaterMark: 0 }))
  } })
  await pulled; abortStream.abort()
  assert.deepEqual(await stalled, { status: 'cancelled' })
  assert.equal(bodyCancelled, true, 'stalled response body is cancelled')
  assert.equal(count, 1, 'cancellation never starts a player-script request')
  console.log('Offline single WebKit HLS route, bounded requests, trust and cancellation passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
