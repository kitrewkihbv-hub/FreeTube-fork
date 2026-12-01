// Offline integration of the test-only WKWebView boundary. No YouTube requests.
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const { app } = require('electron')
const native = require(path.resolve(process.env.NATIVE_WEBKIT_PROBE))
const id = 'abcdefghijk'
const other = 'lmnopqrstuv'
const manifest = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic?signature=fake'
const manifest2 = 'https://manifest.googlevideo.com/api/manifest/hls_variant/synthetic2?signature=fake'
const payload = (videoId, url = manifest) => ({ videoDetails: { videoId }, streamingData: { hlsManifestUrl: url } })
const body = obj => JSON.stringify(obj).replaceAll('<', '\\u003c')
const watchdog = setTimeout(() => { console.error('WebKit fixture timed out'); app.exit(1) }, 45000)
let server
let subframeRequests = 0, slowRequests = 0, slowResponses = 0
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
async function waitUntil(predicate) {
  for (let i = 0; i < 50; i++) { if (predicate()) return; await wait(50) }
  throw Error('A fixture request did not start')
}
async function found(expected, playerId) {
  for (let i = 0; i < 100; i++) {
    const result = native.snapshot()
    if (result.status === 'found') { assert.equal(result.manifestUrl, expected); if (playerId) assert.equal(result.playerId, playerId); return }
    assert.equal(result.status, 'waiting')
    await wait(50)
  }
  throw Error('WebKit did not report a fixture response')
}
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/youtubei/v1/player') {
      const scenario = u.searchParams.get('scenario')
      const video = u.searchParams.get('v')
      const response = scenario === 'wrong' ? payload(other) : payload(video, scenario === 'second' ? manifest2 : manifest)
      const send = () => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(response)) }
      if (scenario === 'slow') { slowRequests++; setTimeout(() => { slowResponses++; send() }, 800) } else send()
      return
    }
    if (u.pathname === '/child-hit') { subframeRequests++; res.writeHead(204); res.end(); return }
    if (u.pathname !== '/watch') { res.writeHead(404); res.end(); return }
    const scenario = u.searchParams.get('scenario')
    const video = u.searchParams.get('v')
    let script = ''
    if (scenario === 'fetch' || scenario === 'second' || scenario === 'slow') {
      script = `${scenario === 'fetch' ? 'window.ytcfg={get:()=>"https://www.youtube.com/s/player/deadbeef/player_es6/base.js"};' : ''}fetch('/youtubei/v1/player?scenario=${scenario}&v=${video}', {method:'POST'}).catch(()=>{})`
    } else if (scenario === 'xhr') {
      script = `let x=new XMLHttpRequest();x.open('POST','/youtubei/v1/player?v=${video}');x.send()`
    } else if (scenario === 'initial') {
      script = `window.ytInitialPlayerResponse=${body(payload(video))}`
    } else if (scenario === 'wrong') {
      script = `fetch('/youtubei/v1/player?scenario=wrong&v=${video}', {method:'POST'}).catch(()=>{})`
    } else if (scenario === 'untrusted') {
      script = `window.webkit.messageHandlers.mactubeHls.postMessage(${body({ videoId: video, manifestUrl: 'https://manifest.googlevideo.com.evil.invalid/api/manifest/hls_playlist/x' })})`
    } else if (scenario === 'subframe') {
      const message = body({ videoId: video, manifestUrl: manifest })
      const frame = `<script>window.webkit.messageHandlers.mactubeHls.postMessage(${message});fetch('/child-hit').catch(()=>{})</script>`
      script = `let f=document.createElement('iframe');f.srcdoc=${JSON.stringify(frame).replaceAll('<', '\\u003c')};document.body.appendChild(f)`
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(`<!doctype html><html><body><script>${script}</script></body></html>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const fixture = (scenario, video = id) => `http://127.0.0.1:${port}/watch?v=${video}&scenario=${scenario}`
  assert.throws(() => native.start(id, 'https://www.youtube.com/watch?v=abcdefghijk'), /Invalid offline fixture/)
  assert.throws(() => native.start('bad', fixture('fetch')), /Invalid offline fixture/)
  assert.throws(() => native.start(id, fixture('fetch', other)), /Invalid offline fixture/)
  assert.throws(() => native.start(id, `http://127.0.0.1:${port}/watch?v=${id}&v=${id}`), /Invalid offline fixture/)
  for (const scenario of ['fetch', 'xhr', 'initial']) {
    native.start(id, fixture(scenario))
    await found(manifest, scenario === 'fetch' ? 'deadbeef' : null)
    native.stop(); assert.deepEqual(native.snapshot(), { status: 'idle' })
  }
  for (const scenario of ['wrong', 'untrusted', 'subframe']) {
    native.start(id, fixture(scenario))
    await wait(500)
    assert.deepEqual(native.snapshot(), { status: 'waiting' }, `${scenario} must not complete extraction`)
    if (scenario === 'subframe') assert.equal(subframeRequests, 1, 'the subframe actually executed')
    native.stop()
  }
  native.start(id, fixture('none'))
  for (let i = 0; i < 100 && native.snapshot().status === 'waiting'; i++) await wait(100)
  assert.deepEqual(native.snapshot(), { status: 'timeout' }, 'silent fixture times out without another source')
  native.stop()
  native.start(id, fixture('slow'))
  await waitUntil(() => slowRequests === 1)
  native.start(other, fixture('second', other))
  await found(manifest2)
  await waitUntil(() => slowResponses === 1)
  await wait(150)
  assert.deepEqual(native.snapshot(), { status: 'found', manifestUrl: manifest2 }, 'old response cannot overwrite newer extraction')
  native.stop(); server.close(); clearTimeout(watchdog)
  console.log('Offline WKWebView fixture: fetch, XHR, initial response, origin/video checks and cancellation passed')
  app.exit(0)
}).catch(error => {
  // All fixture values are synthetic. Do not print real page/network payloads.
  console.error(`WebKit fixture failed: ${error.message}`)
  try { native.stop(); server?.close() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
