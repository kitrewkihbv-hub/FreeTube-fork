// Offline single-route session, cancellation and real loopback wrapper tests.
const assert = require('node:assert/strict')
const http = require('node:http')
const { createNativeEmbedSession, validWrapper } = require('../src/main/nativeEmbedSessionExperiment.cjs')
const handle = Buffer.alloc(8), frame = { x: 5, y: 10, width: 320, height: 180 }, id = 'abcdefghijk'
const token = 'a'.repeat(32), address = `http://127.0.0.1:1234/v1/${token}/index.html`
const get = url => new Promise((resolve, reject) => http.get(url, res => {
  const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }))
}).on('error', reject))
async function run() {
  const watchdog = setTimeout(() => { console.error('Embed session fixture timed out'); process.exit(1) }, 5000)
  for (const value of ['https://127.0.0.1:1234/v1/' + token + '/index.html', 'http://localhost:1234/v1/' + token + '/index.html',
    address + '?x=1', address + '#x', address.replace('index.html', 'indexXhtml'), address.replace('127.0.0.1', 'user@127.0.0.1')]) assert.equal(validWrapper(value), false)
  assert(validWrapper(address))
  let attachCount = 0, destroyCount = 0, loaded = null, startCount = 0, stopCount = 0
  const adapter = { attach(got) { assert.equal(got, handle); attachCount++; return true }, setFrame(...args) { assert.deepEqual(args, [5, 10, 320, 180]) }, loadWrapper(url) { loaded = url }, destroy() { destroyCount++ } }
  const fake = () => ({ async start() { startCount++; return address }, stop() { stopCount++ } })
  const session = createNativeEmbedSession({ adapter, makeWrapper: fake })
  assert.deepEqual(await session.start('bad', handle, frame), { status: 'invalid-input' })
  assert.deepEqual(await session.start(id, handle, frame), { status: 'source-set' })
  assert.equal(loaded, address); assert.equal(startCount, 1); assert.equal(attachCount, 1)
  session.stop(); session.stop(); assert.equal(destroyCount, 1); assert.equal(stopCount, 1)
  const invalid = createNativeEmbedSession({ adapter, makeWrapper: () => ({ start: async () => 'https://evil.invalid/x', stop() { stopCount++ } }) })
  assert.deepEqual(await invalid.start(id, handle, frame), { status: 'unavailable', reason: 'embed-wrapper-invalid' })
  assert.equal(attachCount, 1, 'invalid address never reaches native adapter')
  let resolveLate, lateStops = 0
  const late = createNativeEmbedSession({ adapter, makeWrapper: () => ({ start: () => new Promise(resolve => { resolveLate = resolve }), stop() { lateStops++ } }) })
  const pending = late.start(id, handle, frame)
  await Promise.resolve(); late.stop()
  assert.deepEqual(await pending, { status: 'cancelled' })
  resolveLate(address); await new Promise(resolve => setImmediate(resolve))
  assert(lateStops >= 2, 'late wrapper is stopped again'); assert.equal(attachCount, 1, 'stale result is never attached')
  let finishOld, creations = 0, staleStops = 0
  const newerAddress = `http://127.0.0.1:1235/v1/${'b'.repeat(32)}/index.html`
  const replacement = createNativeEmbedSession({ adapter, makeWrapper: () => ++creations === 1
    ? { start: () => new Promise(resolve => { finishOld = resolve }), stop() { staleStops++ } }
    : { start: async () => newerAddress, stop() {} } })
  const old = replacement.start(id, handle, frame)
  await Promise.resolve()
  const next = replacement.start('lmnopqrstuv', handle, frame)
  assert.deepEqual(await old, { status: 'cancelled' })
  assert.deepEqual(await next, { status: 'source-set' })
  finishOld(address); await new Promise(resolve => setImmediate(resolve))
  assert.equal(loaded, newerAddress, 'late old result cannot overwrite replacement')
  assert(staleStops >= 2); replacement.stop()
  const hangs = createNativeEmbedSession({ adapter, timeoutMs: 10, makeWrapper: () => ({ start: () => new Promise(() => {}), stop() { stopCount++ } }) })
  assert.deepEqual(await hangs.start(id, handle, frame), { status: 'unavailable', reason: 'embed-wrapper-timeout' })
  const beforeFailure = destroyCount
  const fails = createNativeEmbedSession({ adapter: { ...adapter, attach() { throw Error('https://secret.invalid') } }, makeWrapper: fake })
  assert.deepEqual(await fails.start(id, handle, frame), { status: 'unavailable', reason: 'embed-attach' })
  assert.equal(destroyCount, beforeFailure + 1, 'partially attached native surface is destroyed')
  for (const [stage, reason] of [['setFrame', 'embed-geometry'], ['loadWrapper', 'embed-source']]) {
    const failing = createNativeEmbedSession({ adapter: { ...adapter, [stage]() { throw Error('https://secret.invalid/token') } }, makeWrapper: fake })
    const result = await failing.start(id, handle, frame)
    assert.deepEqual(result, { status: 'unavailable', reason })
    assert(!JSON.stringify(result).includes('secret'))
  }
  const makeFailure = createNativeEmbedSession({ adapter, makeWrapper() { throw Error('secret') } })
  assert.deepEqual(await makeFailure.start(id, handle, frame), { status: 'unavailable', reason: 'embed-wrapper-create' })
  const openFailure = createNativeEmbedSession({ adapter, makeWrapper: () => ({ async start() { throw Error('secret') }, stop() {} }) })
  assert.deepEqual(await openFailure.start(id, handle, frame), { status: 'unavailable', reason: 'embed-wrapper-open' })
  // Default local wrapper serves exactly one generated embed document; this
  // adapter records its capability without opening a WebView or contacting it.
  const real = createNativeEmbedSession({ adapter })
  assert.deepEqual(await real.start(id, handle, frame), { status: 'source-set' })
  assert(validWrapper(loaded)); const response = await get(loaded)
  assert.equal(response.status, 200); assert.match(response.body, /youtube.com\/embed\/abcdefghijk/)
  real.stop(); await assert.rejects(get(loaded))
  clearTimeout(watchdog)
  console.log('Offline anonymous embed session single route, lifecycle and cancellation passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
