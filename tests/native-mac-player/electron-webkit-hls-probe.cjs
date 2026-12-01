// Offline end-to-end boundary probe: fixture WKWebView response -> existing
// single-source session -> test-only loopback HLS adapter -> native AVPlayer.
// The mapping is deliberately synthetic and is NOT a production HLS proxy.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { createNativeSingleSourceSession } = require('../../src/main/nativeSingleSourceSession.cjs')
const webkit = require(path.resolve(process.env.NATIVE_WEBKIT_PROBE))
const native = require(path.resolve(process.env.NATIVE_PLAYER_PROBE))
const bytes = readFileSync(path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4'))
const id = 'abcdefghijk'
const fakeManifest = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic?signature=fake'
const watchdog = setTimeout(() => { console.error('WebKit to AVPlayer fixture timed out'); app.exit(1) }, 60000)
let server, win
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
async function waitFor(fn, label) {
  for (let i = 0; i < 200; i++) { if (fn()) return; await wait(100) }
  throw Error(`Timed out at ${label}`)
}
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let playerRequests = 0, playlistRequests = 0, mediaRequests = 0
  const playlist = `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:30\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="media.mp4",BYTERANGE="791@0"\n#EXTINF:30.000,\n#EXT-X-BYTERANGE:${bytes.length - 791}@791\nmedia.mp4\n#EXT-X-ENDLIST\n`
  server = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/watch') {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<script>fetch("/youtubei/v1/player",{method:"POST"}).catch(()=>{})</script>')
    } else if (u.pathname === '/youtubei/v1/player') {
      playerRequests++
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ videoDetails: { videoId: id }, streamingData: { hlsManifestUrl: fakeManifest } }))
    } else if (u.pathname === '/fixture.m3u8') {
      playlistRequests++; res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(playlist)
    } else if (u.pathname === '/media.mp4') {
      mediaRequests++
      const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
      const start = range ? Number(range[1]) : 0
      const end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
      if (start > end || start >= bytes.length) { res.writeHead(416); res.end(); return }
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) })
      res.end(bytes.subarray(start, end + 1))
    } else { res.writeHead(404); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await win.loadURL('data:text/html,<html><body>Offline WebKit to AVPlayer</body></html>')
  let loads = 0, extractionGeneration = 0
  const session = createNativeSingleSourceSession({
    resolve: async (videoId, { signal }) => {
      const generation = ++extractionGeneration
      webkit.start(videoId, `${base}/watch?v=${videoId}`)
      try {
        await waitFor(() => signal.aborted || webkit.snapshot().status !== 'waiting', 'extract')
        if (signal.aborted) throw Error('cancelled')
        const result = webkit.snapshot()
        if (result.status !== 'found') throw Error('fixture unavailable')
        return { manifestUrl: result.manifestUrl }
      } finally { if (generation === extractionGeneration) webkit.stop() }
    },
    adapter: {
      attach: (handle, frame) => { const ok = native.attach(handle); native.setFrame(frame.x, frame.y, frame.width, frame.height); return ok },
      load: url => { assert.equal(url, fakeManifest); loads++; native.loadLocalHls(`${base}/fixture.m3u8`) },
      destroy: () => native.destroy()
    }
  })
  assert.deepEqual(await session.start(id, win.getNativeWindowHandle(), { x: 20, y: 20, width: 320, height: 180 }), { status: 'source-set' })
  assert.equal(loads, 1); assert.equal(playerRequests, 1)
  await waitFor(() => native.snapshot().status === 1, 'player ready')
  await waitFor(() => native.snapshot().seconds > 1, 'player advancing')
  await waitFor(() => native.hasDecodedFrame(), 'decoded frame')
  native.seek(12)
  await waitFor(() => native.snapshot().seconds > 12.25, 'seek')
  native.pause(); await waitFor(() => native.snapshot().rate === 0, 'pause')
  assert.ok(playlistRequests > 0 && mediaRequests > 0)
  session.stop(); assert.throws(() => native.snapshot(), /not attached/)
  assert.deepEqual(webkit.snapshot(), { status: 'idle' })
  server.close(); win.destroy(); clearTimeout(watchdog)
  console.log('Offline WKWebView response -> synthetic HLS mapping -> AVPlayer, decoded frame and seek passed')
  app.exit(0)
}).catch(error => {
  console.error(`WebKit to AVPlayer fixture failed: ${error.message}`)
  try { webkit.stop(); native.destroy(); server?.close(); win?.destroy() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
