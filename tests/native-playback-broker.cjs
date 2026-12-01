const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createNativePlaybackBroker } = require('../src/main/nativePlaybackBroker.cjs')
const id = 'abcdefghijk'
const frame = { x: 20, y: 30, width: 320, height: 180 }
const nativeHandle = Buffer.alloc(8, 0x42)

function windowFixture() {
  const win = new EventEmitter()
  const contents = new EventEmitter()
  const mainFrame = { url: 'app://mactube/watch' }
  contents.mainFrame = mainFrame
  contents.isDestroyed = () => false
  contents.getURL = () => mainFrame.url
  win.webContents = contents
  win.isDestroyed = () => false
  win.getNativeWindowHandle = () => nativeHandle
  return { win, contents, event: { sender: contents, senderFrame: mainFrame } }
}
async function run() {
  const a = windowFixture(), b = windowFixture()
  const windows = new Map([[a.contents, a.win], [b.contents, b.win]])
  const calls = []
  let pending
  const session = {
    start: async (...args) => { calls.push(['start', ...args]); return pending ? pending() : { status: 'source-set' } },
    stop: () => { calls.push(['stop']) }
  }
  let nativeState = { status: 1, seconds: 3, duration: 60, rate: 1, volume: 0.5, muted: false, privateUrl: 'https://secret.invalid/' }
  const adapter = {
    setFrame: (...values) => { calls.push(['frame', ...values]); return true },
    play: () => calls.push(['play']), pause: () => calls.push(['pause']),
    seek: value => calls.push(['seek', value]), setVolume: value => calls.push(['volume', value]),
    setMuted: value => calls.push(['muted', value]), snapshot: () => nativeState
  }
  const broker = createNativePlaybackBroker({ session, adapter, isAppUrl: url => url.startsWith('app://mactube/'), windowForSender: sender => windows.get(sender) })
  const start = event => broker.start(event, id, frame)
  assert.deepEqual(await start({ ...a.event, senderFrame: { url: 'app://mactube/watch' } }), { status: 'denied' }, 'iframe rejected')
  assert.deepEqual(await start({ ...a.event, senderFrame: null }), { status: 'denied' })
  a.event.senderFrame.url = 'https://evil.invalid/'
  assert.deepEqual(await start(a.event), { status: 'denied' })
  a.event.senderFrame.url = 'app://mactube/watch'
  assert.deepEqual(await broker.start(a.event, 'bad', frame), { status: 'invalid-input' })
  assert.equal(calls.length, 0)
  assert.deepEqual(await start(a.event), { status: 'source-set' })
  assert.equal(calls[0][2], nativeHandle, 'native handle comes from the owning BrowserWindow')
  assert.deepEqual(await start(b.event), { status: 'busy' }, 'another window cannot steal the single native view')
  assert.deepEqual(broker.stop(b.event), { status: 'denied' })
  assert.deepEqual(broker.control(b.event, 'pause'), { status: 'denied' })
  assert.deepEqual(broker.snapshot(b.event), { status: 'denied' })
  assert.deepEqual(broker.control(a.event, 'seek', -1), { status: 'invalid-input' })
  assert.deepEqual(broker.control(a.event, 'seek', Infinity), { status: 'invalid-input' })
  assert.deepEqual(broker.control(a.event, 'volume', 1.1), { status: 'invalid-input' })
  assert.deepEqual(broker.control(a.event, 'muted', 'true'), { status: 'invalid-input' })
  assert.deepEqual(broker.control(a.event, 'frame', { ...frame, width: NaN }), { status: 'invalid-input' })
  assert.deepEqual(broker.control(a.event, 'loadHls', 'https://evil.invalid'), { status: 'invalid-input' })
  assert.deepEqual(broker.snapshot(a.event), { status: 'ok', state: { itemStatus: 1, seconds: 3, duration: 60, rate: 1, volume: 0.5, muted: false } })
  nativeState = { ...nativeState, status: 4 }
  assert.deepEqual(broker.snapshot(a.event), { status: 'unavailable' })
  nativeState.status = 1
  assert.deepEqual(broker.control(a.event, 'frame', frame), { status: 'ok', visible: true })
  assert.deepEqual(broker.control(a.event, 'seek', 12), { status: 'ok' })
  assert.deepEqual(broker.control(a.event, 'volume', 0.4), { status: 'ok' })
  assert.deepEqual(broker.control(a.event, 'muted', true), { status: 'ok' })
  assert.deepEqual(broker.control(a.event, 'pause'), { status: 'ok' })
  assert.deepEqual(broker.control(a.event, 'play'), { status: 'ok' })
  calls.splice(1)
  a.contents.emit('did-start-navigation', null, 'x', false, false)
  assert.equal(calls.length, 1, 'subframe navigation does not release')
  a.contents.emit('did-navigate-in-page', null, 'app://mactube/other', true)
  assert.equal(calls.length, 2); assert.deepEqual(calls[1], ['stop'])
  assert.equal(a.contents.listenerCount('did-navigate-in-page'), 0, 'listeners removed on release')
  assert.deepEqual(await start(b.event), { status: 'source-set' })
  assert.deepEqual(broker.stop(b.event), { status: 'stopped' })
  assert.deepEqual(broker.stop(b.event), { status: 'denied' })
  assert.equal(b.win.listenerCount('close'), 0)

  let finish
  pending = () => new Promise(resolve => { finish = resolve })
  const previous = start(a.event)
  a.win.emit('close')
  pending = null
  assert.deepEqual(await start(b.event), { status: 'source-set' })
  finish({ status: 'source-set' })
  assert.deepEqual(await previous, { status: 'cancelled' }, 'stale result cannot disturb a new owner')
  assert.deepEqual(broker.stop(b.event), { status: 'stopped' })

  pending = () => ({ status: 'unavailable', code: 'hls-missing', secret: 'https://secret.invalid' })
  assert.deepEqual(await start(a.event), { status: 'unavailable', code: 'hls-missing' })
  pending = () => ({ status: 'unavailable', code: 'https://secret.invalid' })
  assert.deepEqual(await start(a.event), { status: 'unavailable' }, 'unknown codes are not passed through')
  pending = () => { throw Error('secret stream URL') }
  assert.deepEqual(await start(a.event), { status: 'unavailable' }, 'exceptions are sanitized')
  pending = null
  assert.deepEqual(await start(a.event), { status: 'source-set' })
  a.contents.emit('render-process-gone')
  assert.deepEqual(broker.stop(a.event), { status: 'denied' })
  assert.equal(a.win.listenerCount('close'), 0)
  console.log('Offline native playback broker ownership, caller and lifecycle checks passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
