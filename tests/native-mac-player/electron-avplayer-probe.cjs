// Offline native AVPlayer integration probe. No YouTube, account or real watch view.
const assert = require('node:assert/strict')
const path = require('node:path')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const { app, BrowserWindow } = require('electron')
const { resolveNativeIosHls } = require('../../src/main/nativeIosHlsResolver.cjs')
const { createNativeSingleSourceSession } = require('../../src/main/nativeSingleSourceSession.cjs')
const { createNativePlaybackRuntime } = require('../../src/main/nativePlaybackRuntime.cjs')
const native = require(path.resolve(process.env.NATIVE_PLAYER_PROBE))
const fixture = path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4')
const bytes = readFileSync(fixture)
let server
const watchdog = setTimeout(() => { console.error('Native AVPlayer probe timed out'); app.exit(1) }, 60000)
app.on('window-all-closed', () => {})
async function waitFor(predicate, name, timeout = 12000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw Error(`Native AVPlayer checkpoint timed out: ${name}`)
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await win.loadURL('data:text/html,<html><body>Offline native player probe</body></html>')
  assert.throws(() => native.attach(Buffer.alloc(0)), /handle/)
  assert.equal(native.attach(win.getNativeWindowHandle()), true)
  assert.throws(() => native.setFrame(0, 0, -1, 100), /Invalid/)
  assert.equal(native.setFrame(32, 40, 320, 180), true, 'video fits in window')
  assert.equal(native.setFrame(-1, 40, 320, 180), false, 'hide rather than cover unrelated UI when scrolled')
  assert.equal(native.setFrame(32, 40, 320, 180), true, 'restore after scroll')
  assert.throws(() => native.loadFile('https://example.invalid/video.mp4'), /fixture/i)
  native.loadFile(fixture)
  await waitFor(() => native.snapshot().status === 1, 'ready')
  await waitFor(() => native.snapshot().seconds > 1, 'play')
  await waitFor(() => native.hasDecodedFrame(), 'decoded-frame')
  native.seek(12)
  await waitFor(() => native.snapshot().seconds > 12.25, 'seek')
  native.pause()
  await waitFor(() => native.snapshot().rate === 0, 'pause')
  if (typeof native.play === 'function') {
    native.setVolume(0.5)
    native.setMuted(true)
    assert.equal(native.snapshot().muted, true)
    native.play()
    await waitFor(() => native.snapshot().rate > 0, 'resume')
    native.pause()
  }

  // One local fragmented-MP4 HLS segment, entirely synthetic and offline.
  let playlistRequests = 0, mediaRequests = 0
  const playlist = `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:30\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="media.mp4",BYTERANGE="791@0"\n#EXTINF:30.000,\n#EXT-X-BYTERANGE:${bytes.length - 791}@791\nmedia.mp4\n#EXT-X-ENDLIST\n`
  server = createServer((req, res) => {
    if (req.url === '/fixture.m3u8') { playlistRequests++; res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(playlist); return }
    if (req.url !== '/media.mp4') { res.writeHead(404); res.end(); return }
    mediaRequests++
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
    const start = range ? Number(range[1]) : 0
    const end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    if (start > end || start >= bytes.length) { res.writeHead(416); res.end(); return }
    res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) })
    res.end(bytes.subarray(start, end + 1))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  assert.throws(() => native.loadLocalHls('https://example.invalid/fixture.m3u8'), /Untrusted/)
  native.loadLocalHls(`http://127.0.0.1:${server.address().port}/fixture.m3u8`)
  await waitFor(() => native.snapshot().status === 1, 'hls-ready', 20000)
  await waitFor(() => native.snapshot().seconds > 1, 'hls-play', 20000)
  await waitFor(() => native.hasDecodedFrame(), 'hls-decoded-frame', 20000)
  native.seek(12)
  await waitFor(() => native.snapshot().seconds > 12.25, 'hls-seek', 20000)
  assert.ok(playlistRequests > 0 && mediaRequests > 0, 'AVPlayer consumed the local HLS fixture')
  native.destroy()
  assert.throws(() => native.snapshot(), /not attached/)

  // Offline end-to-end wiring test: a fake, single /player response goes
  // through the real resolver and session. The adapter intentionally maps the
  // fake signed URL to our loopback fixture; it cannot request YouTube. This
  // does not test production networking, packaging, credentials, or renderer UI.
  const fakeId = 'abcdefghijk'
  const fakeManifest = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/fixture'
  let playerRequests = 0
  const nativeSession = createNativeSingleSourceSession({
    resolve: (videoId, { signal }) => resolveNativeIosHls(videoId, {
      signal,
      fetch: async () => {
        playerRequests++
        return new Response(JSON.stringify({
          playabilityStatus: { status: 'OK' }, videoDetails: { videoId: fakeId },
          streamingData: { hlsManifestUrl: fakeManifest }
        }))
      }
    }),
    adapter: {
      attach: (handle, rect) => {
        const attached = native.attach(handle)
        native.setFrame(rect.x, rect.y, rect.width, rect.height)
        return attached
      },
      load: manifest => {
        assert.equal(manifest, fakeManifest)
        native.loadLocalHls(`http://127.0.0.1:${server.address().port}/fixture.m3u8`)
      },
      destroy: () => native.destroy()
    }
  })
  const result = await nativeSession.start(fakeId, win.getNativeWindowHandle(), { x: 32, y: 40, width: 320, height: 180 })
  assert.equal(result.status, 'source-set', 'source set is not a ready/play claim')
  assert.equal(playerRequests, 1, 'one resolver request and no client cycling')
  await waitFor(() => native.snapshot().status === 1, 'session-ready', 20000)
  await waitFor(() => native.snapshot().seconds > 1, 'session-play', 20000)
  await waitFor(() => native.hasDecodedFrame(), 'session-decoded-frame', 20000)
  nativeSession.stop()
  assert.throws(() => native.snapshot(), /not attached/)

  if (typeof native.play === 'function') {
    // Test the production runtime with fake /player networking and a
    // loopback-only test adapter, through the same broker used by IPC.
    let count = 0
    const fakeNative = {
      attach: native.attach, setFrame: native.setFrame, play: native.play, pause: native.pause,
      seek: native.seek, setVolume: native.setVolume, setMuted: native.setMuted,
      snapshot: native.snapshot, destroy: native.destroy,
      loadHls: manifest => {
        assert.equal(manifest, fakeManifest)
        native.loadLocalHls(`http://127.0.0.1:${server.address().port}/fixture.m3u8`)
      }
    }
    const broker = createNativePlaybackRuntime({ native: fakeNative,
      isAppUrl: url => url === win.webContents.getURL(), windowForSender: sender => sender === win.webContents ? win : null,
      fetch: async () => { count++; return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: fakeId }, streamingData: { hlsManifestUrl: fakeManifest } })) }
    })
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    assert.equal((await broker.start(event, fakeId, { x: 32, y: 40, width: 320, height: 180 })).status, 'source-set')
    assert.equal(count, 1)
    assert.deepEqual(broker.control(event, 'play'), { status: 'ok' })
    await waitFor(() => broker.snapshot(event).state?.itemStatus === 1, 'runtime-ready', 20000)
    await waitFor(() => broker.snapshot(event).state?.seconds > 1, 'runtime-play', 20000)
    await waitFor(() => native.hasDecodedFrame(), 'runtime-frame', 20000)
    assert.deepEqual(broker.control(event, 'pause'), { status: 'ok' })
    await waitFor(() => broker.snapshot(event).state?.rate === 0, 'runtime-pause')
    assert.deepEqual(broker.control(event, 'play'), { status: 'ok' })
    assert.deepEqual(broker.stop(event), { status: 'stopped' })
    assert.throws(() => native.snapshot(), /not attached/)
  }
  server.close(); server = null
  assert.equal(native.attach(win.getNativeWindowHandle()), true, 'reattach after destroy')
  native.destroy()
  win.destroy(); clearTimeout(watchdog)
  console.log('Offline Electron native AVPlayer attach, local file and HLS playback, seek, pause and teardown passed; no YouTube.')
  app.exit(0)
}).catch(error => {
  console.error(`Native AVPlayer probe failed: ${error.message}`)
  if (server) server.close()
  clearTimeout(watchdog); app.exit(1)
})
