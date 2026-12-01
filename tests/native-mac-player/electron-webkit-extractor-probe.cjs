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
let server, sentinel
let subframeRequests = 0, slowRequests = 0, slowResponses = 0, allowedRequests = 0, redirectRequests = 0, deniedRequests = 0, watchRequests = 0, playerRequests = 0
const cookieSeen = { firstPage: false, firstFetch: false, secondPage: false, secondFetch: false }
let scenarioUnderTest = 'setup'
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
async function waitUntil(predicate) {
  for (let i = 0; i < 50; i++) { if (predicate()) return; await wait(50) }
  throw Error('A fixture request did not start')
}
async function found(expected, playerId) {
  for (let i = 0; i < 150; i++) {
    const result = native.snapshot()
    if (result.status === 'found') { assert.equal(result.manifestUrl, expected); if (playerId) assert.equal(result.playerId, playerId); return }
    assert.equal(result.status, 'waiting')
    await wait(50)
  }
  throw Error('WebKit did not report a fixture response')
}
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  sentinel = http.createServer((_req, res) => { deniedRequests++; res.writeHead(204); res.end() })
  sentinel.on('upgrade', (_req, socket) => { deniedRequests++; socket.destroy() })
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve))
  const blocked = `http://127.0.0.1:${sentinel.address().port}/blocked`
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/youtubei/v1/player') {
      playerRequests++
      const scenario = u.searchParams.get('scenario')
      const video = u.searchParams.get('v')
      const response = scenario === 'wrong' ? payload(other) : payload(video, scenario === 'second' ? manifest2 : manifest)
      const send = () => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(response)) }
      if (scenario === 'slow') { slowRequests++; setTimeout(() => { slowResponses++; send() }, 800) } else send()
      return
    }
    if (u.pathname === '/child-hit') { subframeRequests++; res.writeHead(204); res.end(); return }
    if (u.pathname === '/cookie-check') {
      const key = u.searchParams.get('case') === 'first' ? 'firstFetch' : 'secondFetch'
      cookieSeen[key] = !!req.headers.cookie?.includes('fixture_marker=synthetic')
      res.writeHead(204); res.end(); return
    }
    if (u.pathname === '/allowed-hit') { allowedRequests++; res.writeHead(204); res.end(); return }
    if (u.pathname === '/redirect') { redirectRequests++; res.writeHead(302, { Location: blocked }); res.end(); return }
    if (u.pathname !== '/watch') { res.writeHead(404); res.end(); return }
    watchRequests++
    const scenario = u.searchParams.get('scenario')
    const video = u.searchParams.get('v')
    if (scenario === 'cookie-first' || scenario === 'cookie-second') {
      cookieSeen[scenario === 'cookie-first' ? 'firstPage' : 'secondPage'] = !!req.headers.cookie?.includes('fixture_marker=synthetic')
    }
    let script = ''
    if (scenario === 'fetch' || scenario === 'late-player' || scenario === 'second' || scenario === 'slow') {
      script = `${scenario === 'fetch' ? 'window.ytcfg={get:()=>"https://www.youtube.com/s/player/deadbeef/player_es6/base.js"};' : ''}fetch('/youtubei/v1/player?scenario=${scenario}&v=${video}', {method:'POST'}).catch(()=>{});${scenario === 'late-player' ? 'setTimeout(()=>window.ytcfg={get:()=>"https://www.youtube.com/s/player/deadbeef/player_es6/base.js"},300)' : ''}`
    } else if (scenario === 'xhr') {
      script = `let x=new XMLHttpRequest();x.open('POST','/youtubei/v1/player?v=${video}');x.send()`
    } else if (scenario === 'initial') {
      script = `window.ytInitialPlayerResponse=${body(payload(video))}`
    } else if (scenario === 'wrong') {
      script = `fetch('/youtubei/v1/player?scenario=wrong&v=${video}', {method:'POST'}).catch(()=>{})`
    } else if (scenario === 'untrusted') {
      script = `window.webkit.messageHandlers.mactubeHls.postMessage(${body({ videoId: video, manifestUrl: 'https://manifest.googlevideo.com.evil.invalid/api/manifest/hls_playlist/x' })})`
    } else if (scenario === 'cookie-first' || scenario === 'cookie-second') {
      const message = body({ videoId: video, manifestUrl: manifest })
      const which = scenario === 'cookie-first' ? 'first' : 'second'
      script = `fetch('/cookie-check?case=${which}').then(()=>window.webkit.messageHandlers.mactubeHls.postMessage(${message})).catch(()=>{})`
    } else if (scenario === 'restricted') {
      const message = body({ videoId: video, manifestUrl: manifest })
      script = `fetch('/allowed-hit').catch(()=>{});fetch(${JSON.stringify(blocked)}).catch(()=>{});fetch('/redirect').catch(()=>{});try{navigator.sendBeacon(${JSON.stringify(blocked)},'synthetic')}catch(e){};try{new WebSocket(${JSON.stringify(blocked.replace('http:', 'ws:'))})}catch(e){};let image=new Image();image.src=${JSON.stringify(blocked)};document.body.appendChild(image);let child=document.createElement('iframe');child.src=${JSON.stringify(blocked)};document.body.appendChild(child);setTimeout(()=>window.webkit.messageHandlers.mactubeHls.postMessage(${message}),1000)`
    } else if (scenario === 'subframe') {
      const message = body({ videoId: video, manifestUrl: manifest })
      const frame = `<script>window.webkit.messageHandlers.mactubeHls.postMessage(${message});fetch('/child-hit').catch(()=>{})</script>`
      script = `let f=document.createElement('iframe');f.srcdoc=${JSON.stringify(frame).replaceAll('<', '\\u003c')};document.body.appendChild(f)`
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      ...(scenario === 'cookie-first' ? { 'Set-Cookie': 'fixture_marker=synthetic; Path=/; HttpOnly; SameSite=Lax' } : {}) })
    res.end(`<!doctype html><html><body><script>${script}</script></body></html>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const fixture = (scenario, video = id) => {
    scenarioUnderTest = scenario
    return `http://127.0.0.1:${port}/watch?v=${video}&scenario=${scenario}`
  }
  assert.throws(() => native.start(id, 'https://www.youtube.com/watch?v=abcdefghijk'), /Invalid offline fixture/)
  assert.throws(() => native.start('bad', fixture('fetch')), /Invalid offline fixture/)
  assert.throws(() => native.start(id, fixture('fetch', other)), /Invalid offline fixture/)
  assert.throws(() => native.start(id, `http://127.0.0.1:${port}/watch?v=${id}&v=${id}`), /Invalid offline fixture/)
  for (const scenario of ['fetch', 'late-player', 'xhr', 'initial']) {
    native.start(id, fixture(scenario))
    await found(manifest, scenario === 'fetch' || scenario === 'late-player' ? 'deadbeef' : null)
    native.stop(); assert.deepEqual(native.snapshot(), { status: 'idle' })
  }
  for (const scenario of ['wrong', 'untrusted', 'subframe']) {
    native.start(id, fixture(scenario))
    if (scenario === 'subframe') await waitUntil(() => subframeRequests > 0)
    else await wait(500)
    assert.deepEqual(native.snapshot(), { status: 'waiting' }, `${scenario} must not complete extraction`)
    if (scenario === 'subframe') assert.equal(subframeRequests, 1, 'the subframe actually executed')
    native.stop()
  }
  assert.throws(() => native.start(id, fixture('fetch'), 'yes'), /Invalid offline fixture/)
  for (let iteration = 0; iteration < 3; iteration++) {
    allowedRequests = 0; redirectRequests = 0; deniedRequests = 0
    native.start(id, fixture('restricted'), true)
    await found(manifest)
    await waitUntil(() => allowedRequests > 0 && redirectRequests > 0)
    await wait(300)
    assert.equal(deniedRequests, 0, 'restricted fixture blocks other ports and redirects')
    native.stop()
  }
  native.start(id, fixture('cookie-first'), true)
  await found(manifest); native.stop()
  native.start(id, fixture('cookie-second'), true)
  await found(manifest); native.stop()
  assert.deepEqual(cookieSeen, { firstPage: false, firstFetch: true, secondPage: false, secondFetch: false },
    'cookies from an extraction do not carry into the next ephemeral store')
  // Cancellation during rule compilation must not load or overwrite a newer page.
  native.start(id, fixture('restricted'), true)
  native.stop()
  native.start(id, fixture('fetch'))
  await found(manifest, 'deadbeef')
  await wait(1000)
  assert.deepEqual(native.snapshot(), { status: 'found', manifestUrl: manifest, playerId: 'deadbeef' })
  native.stop()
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
  native.stop(); server.close(); sentinel.close(); clearTimeout(watchdog)
  console.log('Offline WKWebView fixture: fetch, XHR, initial response, origin/video checks, content rules and cancellation passed')
  app.exit(0)
}).catch(error => {
  // All fixture values are synthetic. Do not print real page/network payloads.
  console.error(`WebKit fixture failed: ${String(error.message).replace(/\s+/g, ' ')}; scenario=${scenarioUnderTest}; watch=${watchRequests}; player=${playerRequests}; cookies=${JSON.stringify(cookieSeen)}; allowed=${allowedRequests}; redirects=${redirectRequests}; denied=${deniedRequests}; status=${native.snapshot().status}`)
  try { native.stop(); server?.close(); sentinel?.close() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
