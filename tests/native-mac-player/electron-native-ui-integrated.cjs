// Real Vue component -> isolated test preload -> guarded broker -> real native
// AVPlayer, with fake /player and strictly loopback synthetic HLS. It cannot
// establish real YouTube compatibility or prove visual composition/audio.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')
const { createNativePlaybackRuntime } = require('../../src/main/nativePlaybackRuntime.cjs')
const native = require(path.resolve(process.env.NATIVE_PLAYER_PROBE))
const videoBytes = readFileSync(path.join(__dirname, '../fixtures/synthetic-playback/video.mp4'))
const audioBytes = readFileSync(path.join(__dirname, '../fixtures/synthetic-playback/audio.mp4'))
const id = 'abcdefghijk'
const manifest = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic'
let server, win
const watchdog = setTimeout(() => { console.error('Integrated native UI smoke timed out'); app.exit(1) }, 90000)
app.on('window-all-closed', () => {})
async function waitFor(test, label) {
  const end = Date.now() + 20000
  while (Date.now() < end) { if (await test()) return; await new Promise(resolve => setTimeout(resolve, 100)) }
  throw Error(`Timeout: ${label}`)
}
app.whenReady().then(async () => {
  let playlistRequests = 0, videoRequests = 0, audioRequests = 0, playerRequests = 0
  const master = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Synthetic",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90,CODECS="avc1.42c00b,mp4a.40.2",AUDIO="audio"\nvideo.m3u8\n'
  const mediaPlaylist = (file, bytes, initLength) => `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:30\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="${file}",BYTERANGE="${initLength}@0"\n#EXTINF:30.000,\n#EXT-X-BYTERANGE:${bytes.length - initLength}@${initLength}\n${file}\n#EXT-X-ENDLIST\n`
  server = createServer((req, res) => {
    const playlist = req.url === '/fixture.m3u8' ? master : req.url === '/video.m3u8' ? mediaPlaylist('video.mp4', videoBytes, 791) : req.url === '/audio.m3u8' ? mediaPlaylist('audio.mp4', audioBytes, 728) : null
    if (playlist) { playlistRequests++; res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(playlist); return }
    const bytes = req.url === '/video.mp4' ? videoBytes : req.url === '/audio.mp4' ? audioBytes : null
    if (!bytes) { res.writeHead(404); res.end(); return }
    if (bytes === videoBytes) videoRequests++; else audioRequests++
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
    const start = range ? Number(range[1]) : 0
    const end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
    if (start > end || start >= bytes.length) { res.writeHead(416); res.end(); return }
    res.writeHead(range ? 206 : 200, { 'Content-Type': bytes === videoBytes ? 'video/mp4' : 'audio/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) })
    res.end(bytes.subarray(start, end + 1))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const testNative = {
    attach: native.attach, setFrame: native.setFrame, play: native.play, pause: native.pause,
    seek: native.seek, setVolume: native.setVolume, setMuted: native.setMuted, snapshot: native.snapshot, destroy: native.destroy,
    loadHls: value => { assert.equal(value, manifest); native.loadLocalHls(`http://127.0.0.1:${server.address().port}/fixture.m3u8`, false) }
  }
  const broker = createNativePlaybackRuntime({ native: testNative,
    isAppUrl: url => url.startsWith('data:text/html,'), windowForSender: sender => BrowserWindow.fromWebContents(sender),
    fetch: async () => {
      playerRequests++
      return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id, title: 'Synthetic video', lengthSeconds: '30' }, streamingData: { hlsManifestUrl: manifest } }))
    }
  })
  ipcMain.handle('native-test-start', (event, videoId, frame) => broker.start(event, videoId, frame))
  ipcMain.handle('native-test-stop', event => broker.stop(event))
  ipcMain.handle('native-test-control', (event, command, value) => broker.control(event, command, value))
  ipcMain.handle('native-test-snapshot', event => broker.snapshot(event))
  win = new BrowserWindow({ show: true, width: 640, height: 400, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    preload: path.join(__dirname, 'native-ui-smoke-preload.cjs')
  } })
  await win.loadURL('data:text/html,<div id="app"></div><style>.nativeSurface{width:320px;height:180px}</style>')
  const bundle = readFileSync(path.join(__dirname, '../../.cache/native-ui-smoke/renderer-integrated.js'), 'utf8')
  await win.webContents.executeJavaScript(bundle)
  await waitFor(() => win.webContents.executeJavaScript('window.nativeIntegratedSmoke.events.some(e => e[0] === "loaded")'), 'component-ready')
  assert.equal(playerRequests, 1, 'one fake resolver request')
  assert.equal(native.snapshot().rate, 0, 'autoplay preference remains paused')
  await win.webContents.executeJavaScript('document.querySelector("button").click()')
  await waitFor(() => native.snapshot().seconds > 7, 'play-and-resume-time')
  await waitFor(() => native.hasDecodedFrame(), 'decoded-frame')
  await waitFor(() => audioRequests > 0, 'audio-media-request')
  assert.ok(playlistRequests > 0 && videoRequests > 0 && audioRequests > 0, 'AVPlayer requested synthetic video and audio')
  await win.webContents.executeJavaScript(`(() => { const volume = document.querySelectorAll('input[type=range]')[1]; volume.value = 0.3; volume.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await waitFor(() => Math.abs(native.snapshot().volume - 0.3) < 0.01, 'volume')
  await win.webContents.executeJavaScript('document.querySelector("button").click()')
  await waitFor(() => native.snapshot().rate === 0, 'pause')
  await win.webContents.executeJavaScript('window.nativeIntegratedSmoke.unmount()')
  await waitFor(() => { try { native.snapshot(); return false } catch { return true } }, 'teardown')
  server.close(); server = null; win.destroy(); clearTimeout(watchdog)
  console.log('Offline Vue, IPC, native AVPlayer, HLS, pause, seek and teardown passed together')
  app.exit(0)
}).catch(error => {
  console.error(`Integrated native UI smoke failed: ${error.message}`)
  if (server) server.close()
  if (win) win.destroy()
  clearTimeout(watchdog); app.exit(1)
})
