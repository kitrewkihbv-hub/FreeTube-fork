const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createNativePlaybackRuntime } = require('../src/main/nativePlaybackRuntime.cjs')
const id = 'abcdefghijk'
const manifestUrl = 'https://manifest.googlevideo.com/api/manifest/hls_variant/synthetic?secret=fake'
const frame = { x: 10, y: 15, width: 300, height: 160 }
async function run() {
  const calls = []
  const frameObj = { url: 'app://bundle/index.html' }
  const wc = new EventEmitter()
  wc.mainFrame = frameObj; wc.getURL = () => frameObj.url; wc.isDestroyed = () => false
  const win = new EventEmitter()
  win.webContents = wc; win.isDestroyed = () => false
  const handle = Buffer.alloc(8); win.getNativeWindowHandle = () => handle
  const event = { sender: wc, senderFrame: frameObj }
  const native = {
    attach: actual => { assert.equal(actual, handle); calls.push('attach'); return true },
    setFrame: () => { calls.push('frame'); return true },
    loadHls: url => { assert.equal(url, manifestUrl); calls.push('load') },
    play: () => calls.push('play'), destroy: () => calls.push('destroy'),
    pause: () => {}, seek: () => {}, setVolume: () => {}, setMuted: () => {},
    snapshot: () => ({ status: 1, seconds: 0, duration: 60, rate: 1, volume: 1, muted: false })
  }
  let requests = 0
  const broker = createNativePlaybackRuntime({ native, isAppUrl: url => url === 'app://bundle/index.html', windowForSender: () => win,
    fetch: async (_url, init) => {
      requests++
      assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
      return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id }, streamingData: { hlsManifestUrl: manifestUrl } }))
    }
  })
  assert.deepEqual(await broker.start(event, id, frame), { status: 'source-set', metadata: { title: '', author: '', channelId: '', duration: 0, familySafe: null, live: false } })
  assert.equal(requests, 1)
  assert.deepEqual(calls, ['attach', 'frame', 'load'], 'source assignment does not autoplay')
  assert.equal(broker.snapshot(event).state.itemStatus, 1)
  assert.deepEqual(broker.control(event, 'play'), { status: 'ok' })
  assert.deepEqual(broker.stop(event), { status: 'stopped' })
  assert.deepEqual(calls, ['attach', 'frame', 'load', 'play', 'destroy'])
  const missing = createNativePlaybackRuntime({ native, isAppUrl: url => url === 'app://bundle/index.html', windowForSender: () => win,
    fetch: async () => new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id }, streamingData: {} }))
  })
  assert.deepEqual(await missing.start(event, id, frame), { status: 'unavailable', code: 'hls-missing' }, 'safe failure survives runtime and broker')
  console.log('Single-request native runtime wiring passed with synthetic dependencies (offline)')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
