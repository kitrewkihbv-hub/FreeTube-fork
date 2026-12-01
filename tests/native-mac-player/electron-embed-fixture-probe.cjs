// Offline visible WKWebView + embedded synthetic media fixture. This never
// contacts YouTube and is not evidence of embed compatibility or audible sound.
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')
const { createNativePlaybackBroker } = require('../../src/main/nativePlaybackBroker.cjs')
const { createNativeEmbedBroker } = require('../../src/main/nativeEmbedBrokerExperiment.cjs')
const { createNativeEmbedSession } = require('../../src/main/nativeEmbedSessionExperiment.cjs')
const { createAnonymousEmbedDocument } = require('../../src/main/nativeYoutubeEmbedExperiment.cjs')
const { createEmbedNetworkRules } = require('../../src/main/nativeEmbedNetworkPolicyExperiment.cjs')
const native = require(path.resolve(process.env.NATIVE_EMBED_PROBE))
const bytes = fs.readFileSync(path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4'))
let fixture, embedServer, sentinel, win, forbidden = 0, watches = 0, embeds = 0, media = 0, redirects = 0
let wrapperMode = 'spoof-test', cspHits = 0
const fixturePath = `/v1/${'c'.repeat(32)}/index.html`
const watchCookies = [], embedCookies = []
const watchdog = setTimeout(() => { console.error('Embedded fixture timed out'); app.exit(1) }, 45000)
app.on('window-all-closed', () => {})
async function waitFor(predicate, label) {
  const end = Date.now() + 12000
  while (Date.now() < end) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 50)) }
  throw Error(`${label} timed out: ${native.snapshot()}`)
}
app.whenReady().then(async () => {
  // Compile and clean the proposed live-destination rules without loading any
  // page; this checks WebKit syntax only, not real network containment.
  native.compileCandidate(JSON.stringify(createEmbedNetworkRules(12345)))
  await waitFor(() => native.snapshot() === 'candidate-ready' || native.snapshot() === 'candidate-failed', 'candidate rules compile')
  assert.equal(native.snapshot(), 'candidate-ready')
  native.destroy()
  sentinel = http.createServer((_req, res) => { forbidden++; res.end() })
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve))
  const serve = (req, res) => {
    const isWrapper = req.socket.localPort === fixture.address().port
    if (isWrapper && req.url === '/wrapper-csp-hit') { cspHits++; res.end(); return }
    if (isWrapper && (req.url === '/watch' || req.url === fixturePath)) {
      watches++; watchCookies.push(!!req.headers.cookie?.includes('fixture_embed=synthetic'))
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Set-Cookie': 'fixture_embed=synthetic; Path=/; HttpOnly; SameSite=Lax' })
      if (wrapperMode === 'document') {
        // Test-only mapping: the real builder never accepts a fixture URL.
        // Replace its YouTube iframe and CSP destination with our second local
        // port so actual WebKit can exercise the wrapper without network access.
        const doc = createAnonymousEmbedDocument('abcdefghijk', { wrapperPort: fixture.address().port })
        const expected = `src="${doc.embedUrl.replaceAll('&', '&amp;')}"`
        assert(doc.html.includes(expected))
        const html = doc.html.replace('frame-src https://www.youtube.com', `frame-src http://127.0.0.1:${embedServer.address().port}`)
          .replace(expected, `src="http://127.0.0.1:${embedServer.address().port}/embed"`)
          .replace('</body>', '<img src="/wrapper-csp-hit"><script>fetch("/wrapper-csp-hit")</script></body>')
        res.end(html)
      } else res.end(`<!doctype html><html><body style="margin:0"><script>window.webkit.messageHandlers.fixture.postMessage('playing')</script><iframe src="http://127.0.0.1:${embedServer.address().port}/embed" style="border:0;width:320px;height:180px" allow="autoplay"></iframe><iframe src="http://127.0.0.1:${sentinel.address().port}/blocked"></iframe></body></html>`)
      return
    }
    if (isWrapper) { res.writeHead(404); res.end(); return }
    if (req.url === '/embed') {
      embeds++; embedCookies.push(!!req.headers.cookie?.includes('fixture_embed=synthetic'))
      res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
      const html = `<!doctype html><html><body style="margin:0"><video id="v" muted playsinline controls width="320" height="180" src="/media.mp4"></video><script>
        fetch('/redirect').catch(()=>{});let img=new Image();img.src='http://127.0.0.1:${sentinel.address().port}/blocked';
        const v=document.getElementById('v');let reported=false;
        v.addEventListener('timeupdate',()=>{if(!reported && v.currentTime > 0.5){reported=true;window.webkit.messageHandlers.fixture.postMessage('playing');v.pause();window.webkit.messageHandlers.fixture.postMessage('paused')}});
        v.play().catch(()=>{});
      </script></body></html>`
      setTimeout(() => res.end(html), 700); return
    }
    if (req.url === '/redirect') { redirects++; res.writeHead(302, { Location: `http://127.0.0.1:${sentinel.address().port}/blocked` }); res.end(); return }
    if (req.url === '/media.mp4') {
      media++; const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
      const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
      if (start > end || start >= bytes.length) { res.writeHead(416); res.end(); return }
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) })
      res.end(bytes.subarray(start, end + 1)); return
    }
    res.writeHead(404); res.end()
  }
  fixture = http.createServer(serve); embedServer = http.createServer(serve)
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve))
  await new Promise(resolve => embedServer.listen(0, '127.0.0.1', resolve))
  win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.join(__dirname, 'native-ui-smoke-preload.cjs')
  } })
  await win.loadURL('data:text/html,<html><body><div id="app"></div>Offline native embedded player fixture</body></html>')
  assert.throws(() => native.attach(Buffer.alloc(0)), /handle/)
  native.attach(win.getNativeWindowHandle())
  assert.throws(() => native.start(0, embedServer.address().port), /Invalid/)
  assert.throws(() => native.start(fixture.address().port, fixture.address().port), /Invalid/)
  assert.throws(() => native.start(fixture.address().port, embedServer.address().port, '/evil'), /Invalid/)
  assert.throws(() => native.setFrame(0, 0, -1, 100), /Invalid/)
  assert.equal(native.setFrame(20, 20, 320, 180), true)
  assert.equal(native.setFrame(-1, 20, 320, 180), false)
  assert.equal(native.setFrame(20, 20, 320, 180), true)
  // Stop while content rules are compiling; the obsolete start must never load.
  native.start(fixture.address().port, embedServer.address().port); native.destroy()
  native.attach(win.getNativeWindowHandle()); native.setFrame(20, 20, 320, 180)
  native.start(fixture.address().port, embedServer.address().port)
  await waitFor(() => watches === 1 && embeds === 1, 'fixture requests')
  assert.equal(native.snapshot(), 'loading', 'main frame cannot spoof embedded-player messages')
  await waitFor(() => native.snapshot() === 'paused', 'fixture playback and pause')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(watches, 1, 'cancelled startup must not load an extra page')
  assert.equal(embeds, 1, 'one embedded player, no source cycling')
  assert(media > 0 && redirects > 0)
  assert.equal(forbidden, 0, 'fixture content rules block other loopback ports and redirects')
  native.destroy(); assert.equal(native.snapshot(), 'idle')
  // Each attachment gets a new ephemeral store: a cookie deliberately set by
  // one synthetic page must not be sent on the next session's first request.
  native.attach(win.getNativeWindowHandle()); native.setFrame(20, 20, 320, 180)
  native.start(fixture.address().port, embedServer.address().port)
  await waitFor(() => native.snapshot() === 'paused', 'second fixture session')
  assert.deepEqual(watchCookies, [false, false])
  assert.deepEqual(embedCookies, [true, true], 'within-session cookies are functional but do not carry over')
  assert.equal(watches, 2); assert.equal(embeds, 2); assert.equal(forbidden, 0)
  native.destroy(); assert.equal(native.snapshot(), 'idle')
  wrapperMode = 'document'

  // Test-only session and guarded existing broker: renderer can supply a
  // video ID and geometry, never the fixture ports, URL or native handle.
  // This proves IPC plumbing only, not a production embed integration.
  let brokerStarts = 0, delayStart = false, failWrapper = false, releaseStart, embedWrapperStops = 0
  const brokerVideoIds = []
  const session = {
    async start(videoId, handle, frame) {
      assert(['abcdefghijk', 'lmnopqrstuv'].includes(videoId)); brokerStarts++; brokerVideoIds.push(videoId)
      native.attach(handle); native.setFrame(frame.x, frame.y, frame.width, frame.height)
      native.start(fixture.address().port, embedServer.address().port)
      return { status: 'source-set' } // Set, not a playback-ready claim.
    },
    stop() { native.destroy() }
  }
  const broker = createNativePlaybackBroker({ session, adapter: native,
    isAppUrl: url => url.startsWith('data:text/html,'), windowForSender: sender => BrowserWindow.fromWebContents(sender) })
  ipcMain.handle('native-test-start', (event, videoId, frame) => broker.start(event, videoId, frame))
  ipcMain.handle('native-test-stop', event => broker.stop(event))
  ipcMain.handle('native-test-control', (event, command, value) => broker.control(event, command, value))
  // Real experimental coordinator with a fixture-only wrapper factory and
  // adapter; URLs remain main-process-only, and no YouTube request is made.
  const embedSession = createNativeEmbedSession({
    adapter: {
      attach(handle) { native.attach(handle); return true },
      setFrame: (...args) => native.setFrame(...args),
      loadWrapper(value) {
        const local = new URL(value)
        assert.equal(local.hostname, '127.0.0.1'); assert.equal(Number(local.port), fixture.address().port)
        native.start(Number(local.port), embedServer.address().port, local.pathname)
      },
      destroy: () => native.destroy()
    },
    makeWrapper(videoId) {
      if (failWrapper) throw Error('https://secret.invalid/token')
      assert(['abcdefghijk', 'lmnopqrstuv'].includes(videoId)); brokerStarts++; brokerVideoIds.push(videoId)
      return { async start() {
        if (delayStart) await new Promise(resolve => { releaseStart = resolve })
        return `http://127.0.0.1:${fixture.address().port}${fixturePath}`
      }, stop() { embedWrapperStops++ } }
    }
  })
  const embedBroker = createNativeEmbedBroker({ session: embedSession, adapter: {
    setFrame: (...args) => native.setFrame(...args),
    snapshot: () => native.snapshot() === 'paused' ? 'loaded' : 'loading'
  }, isAppUrl: url => url.startsWith('data:text/html,'), windowForSender: sender => BrowserWindow.fromWebContents(sender) })
  const embedLeases = []
  ipcMain.handle('native-test-embed-start', (event, id, frame, lease) => { embedLeases.push(lease); return embedBroker.start(event, id, frame, lease) })
  ipcMain.handle('native-test-embed-stop', (event, lease) => embedBroker.stop(event, lease))
  ipcMain.handle('native-test-embed-frame', (event, lease, frame) => embedBroker.frame(event, lease, frame))
  ipcMain.handle('native-test-embed-snapshot', (event, lease) => embedBroker.snapshot(event, lease))
  const call = script => win.webContents.executeJavaScript(script)
  const rect = '{x:20,y:20,width:320,height:180}'
  assert.deepEqual(await call(`window.ftElectron.startNativePlayer('https://evil.invalid/', ${rect})`), { status: 'invalid-input' })
  assert.deepEqual(await call(`window.ftElectron.startNativePlayer('abcdefghijk', ${rect})`), { status: 'source-set' })
  assert.equal(brokerStarts, 1)
  assert.deepEqual(await call(`window.ftElectron.controlNativePlayer('frame', ${rect})`), { status: 'ok', visible: true })
  assert.deepEqual(await call("window.ftElectron.controlNativePlayer('load', 'https://evil.invalid/')"), { status: 'invalid-input' })
  await waitFor(() => native.snapshot() === 'paused', 'broker-driven embed fixture playback')
  assert.deepEqual(await call('window.ftElectron.stopNativePlayer()'), { status: 'stopped' })
  assert.equal(native.snapshot(), 'idle'); assert.equal(forbidden, 0)
  assert.deepEqual(await call(`window.ftElectron.controlNativePlayer('frame', ${rect})`), { status: 'denied' })

  // Mount the real (not yet Watch-wired) Vue embed surface, through the
  // isolated preload and experimental lease broker, over the local fixture.
  await call(fs.readFileSync(path.resolve(__dirname, '../../.cache/native-embed-fixture/renderer.js'), 'utf8'))
  await waitFor(() => brokerStarts === 2, 'Vue component start')
  await waitFor(() => native.snapshot() === 'paused', 'Vue embedded video playback')
  assert.deepEqual(await call('window.nativeEmbedSmoke.events'), ['source-set'])
  assert.equal(watches, 4); assert.equal(embeds, 4)
  await call("window.nativeEmbedSmoke.setVideo('lmnopqrstuv')")
  await waitFor(() => brokerStarts === 3 && native.snapshot() === 'paused', 'Vue video change')
  assert.deepEqual(brokerVideoIds, ['abcdefghijk', 'abcdefghijk', 'lmnopqrstuv'])
  assert.equal(embedLeases.length, 2); assert.notEqual(embedLeases[0], embedLeases[1])
  assert.deepEqual(await call(`window.ftElectron.stopNativeEmbed('${embedLeases[0]}')`), { status: 'denied' })
  assert.deepEqual(await call(`window.ftElectron.setNativeEmbedFrame('${embedLeases[0]}', ${rect})`), { status: 'denied' })
  assert.equal(native.snapshot(), 'paused', 'stale component cannot stop replacement')
  assert.deepEqual(await call('window.nativeEmbedSmoke.events'), ['source-set', 'source-set'])
  await call('window.nativeEmbedSmoke.unmount()')
  await waitFor(() => native.snapshot() === 'idle', 'Vue component teardown')
  assert.deepEqual(await call(`window.ftElectron.controlNativePlayer('frame', ${rect})`), { status: 'denied' })
  delayStart = true
  await call('window.nativeEmbedSmoke.mount()')
  await waitFor(() => brokerStarts === 4 && typeof releaseStart === 'function', 'pending Vue start')
  const priorStops = embedWrapperStops
  await call('window.nativeEmbedSmoke.unmount()')
  await waitFor(() => embedWrapperStops > priorStops && native.snapshot() === 'idle', 'pending Vue start stopped')
  releaseStart()
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(native.snapshot(), 'idle', 'late start cannot revive a destroyed surface')
  assert.deepEqual(await call('window.nativeEmbedSmoke.events'), ['source-set', 'source-set'], 'late start emits no success or error after unmount')
  delayStart = false; failWrapper = true
  await call('window.nativeEmbedSmoke.mount()')
  await waitFor(async () => (await call('window.nativeEmbedSmoke.events')).length === 3, 'safe wrapper failure diagnostic')
  assert.deepEqual(await call('window.nativeEmbedSmoke.events'), ['source-set', 'source-set', 'error:embed-wrapper-create'])
  await call('window.nativeEmbedSmoke.unmount()')
  assert.equal(native.snapshot(), 'idle')
  assert.equal(forbidden, 0)
  assert.equal(cspHits, 0, 'wrapper CSP blocks inline scripts and images even on an allowed fixture origin')
  fixture.close(); embedServer.close(); sentinel.close(); win.destroy(); clearTimeout(watchdog)
  console.log('Offline visible WebKit embedded media, geometry, isolation and cancellation fixture passed')
  app.exit(0)
}).catch(error => {
  console.error(`Embedded fixture failed: ${error.message}; watches=${watches}; embeds=${embeds}; media=${media}; redirects=${redirects}; forbidden=${forbidden}`)
  try { native.destroy(); fixture?.close(); embedServer?.close(); sentinel?.close(); win?.destroy() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
