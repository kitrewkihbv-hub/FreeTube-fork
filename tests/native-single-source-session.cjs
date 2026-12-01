const assert = require('node:assert/strict')
const { validFrame, createNativeSingleSourceSession } = require('../src/main/nativeSingleSourceSession.cjs')
const frame = { x: 20, y: 30, width: 320, height: 180 }
const handle = Buffer.alloc(8)
const url = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/123?secret=fake'
const id = 'abcdefghijk'

async function run() {
  assert.equal(validFrame(frame), true)
  for (const value of [null, { ...frame, width: 0 }, { ...frame, x: NaN }, { ...frame, y: Infinity }, { ...frame, width: 100001 }]) assert.ok(!validFrame(value))
  let events = []
  let count = 0
  const adapter = {
    attach: (h, f) => { assert.equal(h, handle); assert.equal(f, frame); events.push('attach'); return true },
    load: value => { assert.equal(value, url); events.push('load') },
    destroy: () => { events.push('destroy') }
  }
  const session = createNativeSingleSourceSession({ adapter, resolve: async videoId => { count++; assert.equal(videoId, id); events.push('resolve'); return { manifestUrl: url } } })
  assert.deepEqual(await session.start(id, handle, frame), { status: 'source-set' })
  assert.deepEqual(events, ['attach', 'resolve', 'load']); assert.equal(count, 1)
  session.stop(); assert.deepEqual(events, ['attach', 'resolve', 'load', 'destroy'])
  session.stop(); assert.equal(events.filter(v => v === 'destroy').length, 1, 'idempotent stop')
  assert.deepEqual(await session.start('bad', handle, frame), { status: 'invalid-input' })
  assert.deepEqual(await session.start(id, Buffer.alloc(2), frame), { status: 'invalid-input' })
  assert.equal(count, 1, 'invalid input never reaches a source')

  events = []
  const failed = createNativeSingleSourceSession({ adapter, resolve: async () => { events.push('resolve'); throw Error('https://secret.invalid') } })
  assert.deepEqual(await failed.start(id, handle, frame), { status: 'unavailable', code: 'resolver-failed' })
  assert.deepEqual(events, ['attach', 'resolve', 'destroy'], 'failure does not scan or leak error')
  events = []
  const malicious = createNativeSingleSourceSession({ adapter, resolve: async () => ({ manifestUrl: 'https://attacker.invalid/stream' }) })
  assert.deepEqual(await malicious.start(id, handle, frame), { status: 'unavailable', code: 'hls-untrusted' })
  assert.deepEqual(events, ['attach', 'destroy'])
  const knownError = createNativeSingleSourceSession({ adapter, resolve: async () => { const error = Error('secret'); error.code = 'hls-missing'; throw error } })
  assert.deepEqual(await knownError.start(id, handle, frame), { status: 'unavailable', code: 'hls-missing' })
  const unknownError = createNativeSingleSourceSession({ adapter, resolve: async () => { const error = Error('secret'); error.code = 'https://secret.invalid'; throw error } })
  assert.deepEqual(await unknownError.start(id, handle, frame), { status: 'unavailable', code: 'resolver-failed' })
  const attachError = createNativeSingleSourceSession({ adapter: { ...adapter, attach: () => false }, resolve: async () => { throw Error('not reached') } })
  assert.deepEqual(await attachError.start(id, handle, frame), { status: 'unavailable', code: 'attach-failed' })
  const loadError = createNativeSingleSourceSession({ adapter: { ...adapter, load: () => { throw Error('secret') } }, resolve: async () => ({ manifestUrl: url }) })
  assert.deepEqual(await loadError.start(id, handle, frame), { status: 'unavailable', code: 'load-failed' })

  events = []
  let finish, signal
  const waiting = createNativeSingleSourceSession({ adapter, resolve: async (_id, opts) => { signal = opts.signal; return new Promise(resolve => { finish = resolve }) } })
  const pending = waiting.start(id, handle, frame)
  waiting.stop(); assert.equal(signal.aborted, true)
  finish({ manifestUrl: url })
  assert.deepEqual(await pending, { status: 'cancelled' })
  assert.deepEqual(events, ['attach', 'destroy'], 'late response cannot load after navigation')

  events = []; let firstFinish; let calls = 0
  const switching = createNativeSingleSourceSession({ adapter, resolve: async () => ++calls === 1 ? new Promise(resolve => { firstFinish = resolve }) : { manifestUrl: url } })
  const first = switching.start(id, handle, frame)
  assert.deepEqual(await switching.start(id, handle, frame), { status: 'source-set' })
  firstFinish({ manifestUrl: url })
  assert.deepEqual(await first, { status: 'cancelled' })
  assert.deepEqual(events, ['attach', 'destroy', 'attach', 'load'], 'stale completion cannot destroy or load the newer player')
  switching.stop()
  console.log('Single-source native session lifecycle and stale-navigation tests passed (offline)')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
