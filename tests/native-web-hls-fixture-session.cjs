// Offline lifecycle tests for the unshipped single-route fixture integration.
const assert = require('node:assert/strict')
const { createWebHlsFixtureSession, validLoopbackAddress } = require('../src/main/nativeWebHlsFixtureSession.cjs')
const id = 'abcdefghijk', handle = Buffer.alloc(8), frame = { x: 0, y: 0, width: 100, height: 100 }
const root = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/fixture?signature=fake'
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/n/abcdef/variant.m3u8\n'
const address = `http://127.0.0.1:12345/v1/${'a'.repeat(32)}/${'b'.repeat(32)}/index.m3u8`
const solve = async () => ({ type: 'result', responses: [{ type: 'result', data: { abcdef: 'fedcba' } }] })
async function run() {
  assert(validLoopbackAddress(address))
  for (const value of [null, 'http://127.0.0.1/fixture.m3u8', address.replace('127.0.0.1', 'example.com'), address + '?secret=x', address.replace('http://', 'http://user@')]) assert(!validLoopbackAddress(value))
  let events = [], calls = 0, stops = 0
  const adapter = {
    attach: () => { events.push('attach'); return true },
    loadLoopback: url => { assert.equal(url, address); events.push('load') },
    destroy: () => events.push('destroy')
  }
  const fetch = async (url, options) => {
    calls++
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error')
    return new Response(url === root ? master : 'synthetic script')
  }
  const extract = async videoId => { assert.equal(videoId, id); events.push('extract'); return { manifestUrl: root, playerId: 'deadbeef' } }
  let setup
  const makeProxy = options => {
    setup = options
    return { start: async () => address, stop: () => { stops++ } }
  }
  const session = createWebHlsFixtureSession({ adapter, extract, fetch, solve, makeProxy })
  assert.deepEqual(await session.start(id, handle, frame), { status: 'source-set' })
  assert.deepEqual(events, ['attach', 'extract', 'load'])
  assert.equal(calls, 2); assert.equal(setup.rootUrl, root); assert.deepEqual(setup.mapping, { unsolved: 'abcdef', solved: 'fedcba' })
  session.stop(); session.stop()
  assert.equal(stops, 1); assert.deepEqual(events, ['attach', 'extract', 'load', 'destroy'])

  events = []; calls = 0
  const invalid = createWebHlsFixtureSession({ adapter, extract, fetch, solve, makeProxy: () => ({ start: async () => 'http://evil.test/foo', stop: () => { stops++ } }) })
  assert.deepEqual(await invalid.start(id, handle, frame), { status: 'unavailable', code: 'resolver-failed' })
  assert.deepEqual(events, ['attach', 'extract', 'destroy']); assert.equal(calls, 2)
  events = []; calls = 0
  const failed = createWebHlsFixtureSession({ adapter, extract, fetch: async () => { calls++; throw Error(root) }, solve, makeProxy })
  assert.deepEqual(await failed.start(id, handle, frame), { status: 'unavailable', code: 'request-failed' })
  assert.equal(calls, 1, 'no alternate request after failure'); assert.deepEqual(events, ['attach', 'extract', 'destroy'])

  events = []; let finishStart, started
  const entered = new Promise(resolve => { started = resolve })
  let cancelledStops = 0
  const waiting = createWebHlsFixtureSession({ adapter, extract, fetch, solve, makeProxy: () => ({
    start: () => { started(); return new Promise(resolve => { finishStart = resolve }) },
    stop: () => { cancelledStops++ }
  }) })
  const pending = waiting.start(id, handle, frame)
  await entered
  waiting.stop()
  assert.deepEqual(await pending, { status: 'cancelled' })
  assert.deepEqual(events, ['attach', 'extract', 'destroy'])
  finishStart(address); await new Promise(resolve => setImmediate(resolve))
  assert(cancelledStops >= 2, 'late proxy startup is stopped as well')
  assert(!events.includes('load'))

  events = []; let finishFirst, proxyNumber = 0, firstStops = 0, secondStops = 0
  const switching = createWebHlsFixtureSession({ adapter, extract, fetch, solve, makeProxy: () => {
    if (++proxyNumber === 1) return { start: () => new Promise(resolve => { finishFirst = resolve }), stop: () => { firstStops++ } }
    return { start: async () => address, stop: () => { secondStops++ } }
  } })
  const old = switching.start(id, handle, frame)
  while (!finishFirst) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await switching.start(id, handle, frame), { status: 'source-set' })
  assert.deepEqual(await old, { status: 'cancelled' })
  finishFirst(address); await new Promise(resolve => setImmediate(resolve))
  assert(firstStops >= 2); assert.equal(secondStops, 0, 'stale completion cannot stop newer proxy')
  switching.stop(); assert.equal(secondStops, 1)
  console.log('Offline single-route fixture session lifecycle and cancellation passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
