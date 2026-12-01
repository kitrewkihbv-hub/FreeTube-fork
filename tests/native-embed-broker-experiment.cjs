// Offline-only ownership, lease, lifecycle and secret-redaction tests.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createNativeEmbedBroker } = require('../src/main/nativeEmbedBrokerExperiment.cjs')
const frame = { x: 1, y: 2, width: 320, height: 180 }
const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32)
function makeWindow() {
  const win = new EventEmitter(), sender = new EventEmitter()
  sender.mainFrame = { url: 'app://trusted/' }
  sender.getURL = () => 'app://trusted/'
  sender.isDestroyed = () => false
  win.webContents = sender; win.isDestroyed = () => false
  win.getNativeWindowHandle = () => Buffer.alloc(8)
  return { win, event: { sender, senderFrame: sender.mainFrame } }
}
async function test() {
  let stopCount = 0, startCount = 0, finish = null, hold = false, fail = false, setFrameCount = 0
  const session = { async start() {
    startCount++
    if (hold) await new Promise(resolve => { finish = resolve })
    if (fail) throw Error('https://secret.invalid/token')
    return { status: 'source-set' }
  }, stop() { stopCount++ } }
  const adapter = { setFrame: () => { setFrameCount++; return true } }
  const first = makeWindow(), second = makeWindow()
  const windows = new Map([[first.event.sender, first.win], [second.event.sender, second.win]])
  const broker = createNativeEmbedBroker({ session, adapter, isAppUrl: url => url === 'app://trusted/', windowForSender: sender => windows.get(sender) })
  const bad = { sender: first.event.sender, senderFrame: { url: 'app://trusted/' } }
  assert.deepEqual(await broker.start(bad, 'abcdefghijk', frame, a), { status: 'denied' })
  assert.deepEqual(await broker.start(first.event, 'https://evil.invalid', frame, a), { status: 'invalid-input' })
  assert.deepEqual(await broker.start(first.event, 'abcdefghijk', frame, 'x'), { status: 'invalid-input' })
  assert.deepEqual(await broker.start(first.event, 'abcdefghijk', frame, a), { status: 'source-set' })
  assert.deepEqual(await broker.start(second.event, 'abcdefghijk', frame, b), { status: 'busy' })
  assert.deepEqual(await broker.start(first.event, 'abcdefghijk', frame, a), { status: 'invalid-input' })
  assert.deepEqual(broker.frame(first.event, a, frame), { status: 'ok', visible: true })
  assert.deepEqual(broker.frame(first.event, a, { ...frame, width: -1 }), { status: 'invalid-input' })
  assert.deepEqual(await broker.start(first.event, 'lmnopqrstuv', frame, b), { status: 'source-set' })
  assert.equal(stopCount, 1)
  assert.deepEqual(broker.stop(first.event, a), { status: 'denied' })
  assert.deepEqual(broker.frame(first.event, a, frame), { status: 'denied' })
  assert.deepEqual(broker.stop(second.event, b), { status: 'denied' })
  assert.deepEqual(broker.frame(first.event, b, frame), { status: 'ok', visible: true })
  assert.equal(setFrameCount, 2)
  assert.deepEqual(broker.stop(first.event, b), { status: 'stopped' })
  assert.equal(stopCount, 2)
  hold = true
  const pending = broker.start(first.event, 'abcdefghijk', frame, c)
  assert.deepEqual(broker.frame(first.event, c, frame), { status: 'denied' })
  assert.deepEqual(broker.stop(first.event, c), { status: 'stopped' })
  finish(); assert.deepEqual(await pending, { status: 'cancelled' })
  hold = false; fail = true
  const failure = await broker.start(first.event, 'abcdefghijk', frame, a)
  assert.deepEqual(failure, { status: 'unavailable' }); assert(!JSON.stringify(failure).includes('secret'))
  fail = false
  assert.deepEqual(await broker.start(first.event, 'abcdefghijk', frame, b), { status: 'source-set' })
  first.event.sender.emit('did-start-navigation', {}, 'app://elsewhere', false, true)
  assert.deepEqual(broker.stop(first.event, b), { status: 'denied' })
  assert.equal(first.win.listenerCount('close'), 0)
  assert.equal(startCount, 5)
  for (const [input, expected] of [['embed-attach', 'embed-attach'], ['https://secret.invalid/token', 'embed-start']]) {
    const diagnostic = createNativeEmbedBroker({ session: { start: async () => ({ status: 'unavailable', reason: input }), stop() {} },
      adapter, isAppUrl: url => url === 'app://trusted/', windowForSender: sender => windows.get(sender) })
    assert.deepEqual(await diagnostic.start(first.event, 'abcdefghijk', frame, a), { status: 'unavailable', reason: expected })
  }
  console.log('Offline embed broker caller, lease, cancellation and teardown passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
