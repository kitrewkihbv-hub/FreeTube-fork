// Offline-only AVPlayer probe for the experimental Node loopback HLS proxy.
// The injected fetch never accesses the network; all bytes are synthetic.
const assert = require('node:assert/strict')
const path = require('node:path')
const { readFileSync } = require('node:fs')
const { app, BrowserWindow } = require('electron')
const { createLoopbackHlsProxy } = require('../../src/main/nativeLoopbackHlsProxy.cjs')
const native = require(path.resolve(process.env.NATIVE_PLAYER_PROBE))
const video = readFileSync(path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4'))
const audio = readFileSync(path.resolve(__dirname, '../fixtures/synthetic-playback/audio.mp4'))
const root = 'https://manifest.googlevideo.com/api/manifest/hls_variant/fixture/master.m3u8'
const master = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Synthetic",DEFAULT=YES,AUTOSELECT=YES,URI="/n/abc/audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=160x90,CODECS="avc1.42c00b,mp4a.40.2",AUDIO="audio"\n/n/abc/video.m3u8\n'
const bare = process.env.HLS_FIXTURE_BARE === '1'
const mediaPath = name => `/n/abc/${bare ? 'len/30000/' : ''}${name}.mp4`
const playlist = (name, data, init) => `#EXTM3U\n#EXT-X-VERSION:7\n${bare ? '' : '#EXT-X-TARGETDURATION:30\n'}#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="${mediaPath(name)}",BYTERANGE="${init}@0"\n${bare ? '' : '#EXTINF:30.000,\n'}#EXT-X-BYTERANGE:${data.length - init}@${init}\n${mediaPath(name)}\n#EXT-X-ENDLIST\n`
const counts = { master: 0, videoPlaylist: 0, audioPlaylist: 0, video: 0, audio: 0 }
let proxy, win
const watchdog = setTimeout(() => { console.error('Loopback HLS fixture timed out'); app.exit(1) }, 70000)
app.on('window-all-closed', () => {})
async function waitFor(fn, label) {
  for (let i = 0; i < 250; i++) { if (fn()) return; await new Promise(resolve => setTimeout(resolve, 100)) }
  throw Error(`Timed out at ${label}`)
}
async function fetchFixture(url, options) {
  assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error')
  assert(!options.headers.Cookie && !options.headers.Authorization)
  let body, key
  if (url === root) { key = 'master'; body = master }
  else if (url === 'https://manifest.googlevideo.com/n/xyz/video.m3u8') { key = 'videoPlaylist'; body = playlist('video', video, 791) }
  else if (url === 'https://manifest.googlevideo.com/n/xyz/audio.m3u8') { key = 'audioPlaylist'; body = playlist('audio', audio, 728) }
  else if (url === `https://manifest.googlevideo.com/n/xyz/${bare ? 'len/30000/' : ''}video.mp4`) { key = 'video'; body = video }
  else if (url === `https://manifest.googlevideo.com/n/xyz/${bare ? 'len/30000/' : ''}audio.mp4`) { key = 'audio'; body = audio }
  else throw Error('unexpected fixture request')
  counts[key]++
  if (options.headers.Range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(options.headers.Range)
    assert(match && Buffer.isBuffer(body))
    const start = Number(match[1]), end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1
    if (start > end) return new Response(null, { status: 416 })
    return new Response(body.subarray(start, end + 1), { status: 206, headers: { 'content-type': key === 'audio' ? 'audio/mp4' : 'video/mp4', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${body.length}` } })
  }
  return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)), 'content-type': key === 'audio' ? 'audio/mp4' : 'video/mp4' } })
}
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await win.loadURL('data:text/html,<html><body>Offline loopback HLS fixture</body></html>')
  proxy = createLoopbackHlsProxy({ rootUrl: root, mapping: { unsolved: 'abc', solved: 'xyz' }, fetch: fetchFixture })
  const address = await proxy.start()
  assert.equal(native.attach(win.getNativeWindowHandle()), true)
  native.setFrame(20, 20, 320, 180)
  native.loadLocalHls(address)
  await waitFor(() => native.snapshot().status === 1, 'ready')
  await waitFor(() => native.snapshot().seconds > 1, 'playing')
  await waitFor(() => native.hasDecodedFrame(), 'decoded frame')
  native.seek(12)
  await waitFor(() => native.snapshot().seconds > 12.25, 'seek')
  native.pause()
  await waitFor(() => native.snapshot().rate === 0, 'pause')
  await waitFor(() => Object.values(counts).every(value => value > 0), 'separate video and audio fetched via proxy')
  native.destroy(); proxy.stop(); win.destroy(); clearTimeout(watchdog)
  console.log('Offline loopback HLS proxy and AVPlayer fixture passed')
  app.exit(0)
}).catch(error => {
  let diagnostic = {}
  try { diagnostic = { player: native.snapshot(), errors: native.fixturePlayerErrors(), counts } } catch {}
  console.error(`Loopback HLS fixture failed: ${error.message}; fixture-diagnostic=${JSON.stringify(diagnostic)}`)
  try { native.destroy(); proxy?.stop(); win?.destroy() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
