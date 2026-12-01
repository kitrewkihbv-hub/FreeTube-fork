// Offline-only policy and lifecycle tests. No public network or real DNS.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const httpModule = require('node:http')
const { Readable } = require('node:stream')
const { createAnonymousHlsTransport, isPublicV4, allowedUrl, safeRange } = require('../src/main/nativeHlsTransportExperiment.cjs')
const { resolveWebKitHls } = require('../src/main/nativeWebHlsResolver.cjs')
const { createLoopbackHlsProxy } = require('../src/main/nativeLoopbackHlsProxy.cjs')
const media = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/fake?sig=synthetic'
const script = 'https://www.youtube.com/s/player/deadbeef/player_es6.vflset/en_US/base.js'
const options = { method: 'GET', credentials: 'omit', redirect: 'error', headers: { 'User-Agent': 'ignored', Origin: 'ignored', Referer: 'ignored' } }
function fakeHttp(status = 200, data = 'synthetic') {
  const calls = []
  function request(url, opts, callback) {
    const req = new EventEmitter()
    req.destroyed = false
    req.destroy = error => { req.destroyed = true; if (error) queueMicrotask(() => req.emit('error', error)) }
    req.end = () => setImmediate(() => {
      if (req.destroyed) return
      const incoming = Readable.from([Buffer.from(data)])
      incoming.statusCode = status
      incoming.headers = { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength(data)), 'set-cookie': ['fixture=secret'] }
      calls.at(-1).incoming = incoming
      callback(incoming)
    })
    calls.push({ url: url.href, opts, req })
    return req
  }
  return { request, calls }
}
async function run() {
  for (const ip of ['8.8.8.8', '142.250.1.2', '1.1.1.1']) assert(isPublicV4(ip), ip)
  for (const ip of ['127.0.0.1', '0.1.2.3', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '192.0.2.1', '198.18.0.1', '198.51.100.4', '203.0.113.8', '224.0.0.1', '255.255.255.255', '::1', '::ffff:127.0.0.1', 'invalid']) assert(!isPublicV4(ip), ip)
  for (const url of ['http://manifest.googlevideo.com/x', 'https://manifest.googlevideo.com.evil.test/x', 'https://user@manifest.googlevideo.com/x', 'https://manifest.googlevideo.com:444/x', 'https://manifest.googlevideo.com/x#x', 'https://www.youtube.com/watch?v=anything', `${script}?secret=x`, 'https://youtube.com/s/player/deadbeef/player_es6.vflset/en_US/base.js']) assert.equal(allowedUrl(url), null)
  assert(allowedUrl(media)); assert(allowedUrl(script))
  assert.equal(allowedUrl(`https://manifest.googlevideo.com/${'é'.repeat(3000)}`), null, 'expanded URL is bounded')
  assert.equal(safeRange('bytes=1-3'), 'bytes=1-3')
  for (const range of ['bytes=-10', 'bytes=1-2,3-4', 'bytes=5-1', 'bytes=9999999999999-', 'items=1-2']) assert.equal(safeRange(range), false)
  const http = fakeHttp()
  const fetch = createAnonymousHlsTransport({ lookup: async () => [{ address: '127.0.0.1', family: 4 }, { address: '142.250.1.2', family: 4 }], request: http.request })
  const response = await fetch(media, { ...options, headers: { ...options.headers, Range: 'bytes=1-3' } })
  assert.equal(response.ok, true); assert.equal(response.url, media); assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(await new Response(response.body).text(), 'synthetic')
  assert.equal(http.calls.length, 1)
  const call = http.calls[0]
  assert.equal(call.opts.agent, false); assert.equal(call.opts.family, 4); assert.equal(call.opts.autoSelectFamily, false); assert.equal(call.opts.maxHeaderSize, 16384)
  assert.equal(call.opts.headers.Origin, 'https://www.youtube.com'); assert.equal(call.opts.headers.Referer, 'https://www.youtube.com/')
  assert.equal(call.opts.headers.Range, 'bytes=1-3'); assert(!call.opts.headers.Cookie && !call.opts.headers.Authorization)
  let pinned
  call.opts.lookup('manifest.googlevideo.com', {}, (_err, address, family) => { pinned = { address, family } })
  assert.deepEqual(pinned, { address: '142.250.1.2', family: 4 })
  call.opts.lookup('wrong.invalid', {}, error => { assert.equal(error.code, 'dns-failed') })
  const playerResponse = await fetch(script, { ...options, headers: { 'User-Agent': 'ignored' } })
  assert.equal(await new Response(playerResponse.body).text(), 'synthetic')
  assert.equal(http.calls[1].opts.headers.Origin, undefined); assert.equal(http.calls[1].opts.headers.Referer, undefined)
  for (const invalidOptions of [
    { ...options, redirect: 'follow' }, { ...options, credentials: 'include' }, { ...options, method: 'POST' },
    { ...options, headers: { Cookie: 'fake' } }, { ...options, headers: { Authorization: 'Bearer fake' } },
    { ...options, headers: { Range: 'bytes=0-1,3-4' } }, { ...options, signal: {} }
  ]) await assert.rejects(fetch(media, invalidOptions), error => error.code === 'invalid-input')
  await assert.rejects(fetch(script, { ...options, headers: { Range: 'bytes=0-1' } }), error => error.code === 'invalid-input')
  assert.equal(http.calls.length, 2, 'invalid options never reach transport')
  let contacts = 0
  const blocked = createAnonymousHlsTransport({ lookup: async () => [{ address: '169.254.169.254', family: 4 }], request: () => { contacts++ } })
  await assert.rejects(blocked(media, options), error => error.code === 'dns-failed' && !error.message.includes('synthetic'))
  assert.equal(contacts, 0, 'private DNS result never reaches transport')
  const redirectHttp = fakeHttp(302)
  const redirect = createAnonymousHlsTransport({ lookup: async () => [{ address: '1.1.1.1', family: 4 }], request: redirectHttp.request })
  await assert.rejects(redirect(media, options), error => error.code === 'network-failed')
  assert.equal(redirectHttp.calls.length, 1, 'redirect never creates another request')
  const unauthorizedHttp = fakeHttp(403)
  const unauthorized = createAnonymousHlsTransport({ lookup: async () => [{ address: '1.1.1.1', family: 4 }], request: unauthorizedHttp.request })
  const denied = await unauthorized(media, options)
  assert.equal(denied.ok, false); assert.equal(denied.status, 403); await new Response(denied.body).text()
  const abort = new AbortController()
  let finishDns
  const slow = createAnonymousHlsTransport({ lookup: () => new Promise(resolve => { finishDns = resolve }), request: () => { contacts++ }, timeoutMs: 1000 })
  const pending = slow(media, { ...options, signal: abort.signal })
  await Promise.resolve(); abort.abort()
  await assert.rejects(pending, error => error.code === 'cancelled')
  finishDns([{ address: '1.1.1.1', family: 4 }]); await new Promise(resolve => setImmediate(resolve))
  assert.equal(contacts, 0, 'late DNS cannot initiate a request')
  const timeout = createAnonymousHlsTransport({ lookup: () => new Promise(() => {}), request: () => { contacts++ }, timeoutMs: 10 })
  await assert.rejects(timeout(media, options), error => error.code === 'timeout')

  // Exercise actual Node HTTP streams against loopback-only fixtures. This
  // injected mapping deliberately does not test TLS or real DNS behavior.
  let sentinelHits = 0, credentials = 0, streamClosed
  const counts = { master: 0, player: 0, variant: 0, segment: 0 }
  const closed = new Promise(resolve => { streamClosed = resolve })
  const sentinel = httpModule.createServer((_req, res) => { sentinelHits++; res.end() })
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve))
  const upstream = httpModule.createServer((req, res) => {
    if (req.headers.cookie || req.headers.authorization) credentials++
    const url = new URL(req.url, 'http://127.0.0.1')
    const mode = url.searchParams.get('mode')
    if (mode === 'master') { counts.master++; res.writeHead(200); res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/n/abc/video.m3u8\n'); return }
    if (url.pathname === '/s/player/deadbeef/player_es6.vflset/en_US/base.js') { counts.player++; res.writeHead(200); res.end('synthetic player'); return }
    if (url.pathname === '/n/xyz/video.m3u8') { counts.variant++; res.writeHead(200); res.end('#EXTM3U\n#EXTINF:1,\n/n/abc/media.mp4\n#EXT-X-ENDLIST\n'); return }
    if (url.pathname === '/n/xyz/media.mp4') { counts.segment++; res.writeHead(200); res.end('synthetic media'); return }
    if (mode === 'redirect') { res.writeHead(302, { Location: `http://127.0.0.1:${sentinel.address().port}/secret` }); res.end(); return }
    if (mode === 'slow') { res.writeHead(200); res.write('first'); res.on('close', streamClosed); return }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('local fixture')
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const localRequest = (url, opts, callback) => httpModule.request(`http://127.0.0.1:${upstream.address().port}${url.pathname}${url.search}`,
    { method: opts.method, headers: opts.headers, agent: false }, callback)
  const publicLookup = async () => [{ address: '1.1.1.1', family: 4 }]
  const local = createAnonymousHlsTransport({ lookup: publicLookup, request: localRequest, timeoutMs: 3000 })
  try {
    const data = await local(`${media}&mode=ok`, options)
    assert.equal(await new Response(data.body).text(), 'local fixture')
    await assert.rejects(local(`${media}&mode=redirect`, options), error => error.code === 'network-failed')
    assert.equal(sentinelHits, 0); assert.equal(credentials, 0)
    const controller = new AbortController()
    const stalled = await local(`${media}&mode=slow`, { ...options, signal: controller.signal })
    const reader = stalled.body.getReader()
    assert.equal(Buffer.from((await reader.read()).value).toString(), 'first')
    controller.abort()
    await assert.rejects(reader.read())
    await closed
    const deadline = createAnonymousHlsTransport({ lookup: publicLookup, request: localRequest, timeoutMs: 50 })
    const timedStream = await deadline(`${media}&mode=slow`, options)
    const timedReader = timedStream.body.getReader()
    assert.equal(Buffer.from((await timedReader.read()).value).toString(), 'first')
    await assert.rejects(timedReader.read(), error => error.code === 'timeout')
    const root = `${media}&mode=master`
    const resolved = await resolveWebKitHls('abcdefghijk', {
      extract: async () => ({ manifestUrl: root, playerId: 'deadbeef' }), fetch: local,
      solve: async () => ({ type: 'result', responses: [{ type: 'result', data: { abc: 'xyz' } }] })
    })
    assert.deepEqual(resolved, { status: 'source-ready', manifestUrl: root, mapping: { unsolved: 'abc', solved: 'xyz' } })
    const proxy = createLoopbackHlsProxy({ rootUrl: resolved.manifestUrl, mapping: resolved.mapping, fetch: local })
    const get = url => new Promise((resolve, reject) => httpModule.get(url, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }))
      response.on('error', reject)
    }).on('error', reject))
    try {
      const master = await get(await proxy.start())
      assert.equal(master.status, 200)
      const variant = await get(master.body.match(/http:\/\/127\.0\.0\.1:[^\s]+/)[0])
      assert.equal(variant.status, 200)
      const segment = await get(variant.body.match(/http:\/\/127\.0\.0\.1:[^\s]+/)[0])
      assert.equal(segment.body, 'synthetic media')
      assert.deepEqual(counts, { master: 2, player: 1, variant: 1, segment: 1 })
      assert.equal(sentinelHits, 0); assert.equal(credentials, 0)
    } finally { proxy.stop() }
  } finally { upstream.close(); sentinel.close() }
  console.log('Offline anonymous HLS transport policy, redirects, DNS pinning and cancellation passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
