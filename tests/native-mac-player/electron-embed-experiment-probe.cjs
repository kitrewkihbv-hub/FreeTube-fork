// Offline-only smoke of the separate experimental WKWebView addon. The
// fixture compile flag permits a second loopback origin; no YouTube is loaded.
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { app, BrowserWindow, ipcMain } = require('electron')
const { createNativeEmbedBroker } = require('../../src/main/nativeEmbedBrokerExperiment.cjs')
const { createEmbedNetworkRules } = require('../../src/main/nativeEmbedNetworkPolicyExperiment.cjs')
const { createNativeEmbedSession } = require('../../src/main/nativeEmbedSessionExperiment.cjs')
const native = require(path.resolve(process.env.NATIVE_EMBED_EXPERIMENT))
const release = require(path.resolve(process.env.NATIVE_EMBED_EXPERIMENT_RELEASE))
const bytes = fs.readFileSync(path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4'))
let wrapper, mediaServer, sentinel, win, wrappers = 0, embeds = 0, media = 0, played = 0, forbidden = 0
let redirectEmbed = false
const token = randomBytes(16).toString('hex')
const watchdog = setTimeout(() => { console.error('Embed experiment timed out'); app.exit(1) }, 50000)
app.on('window-all-closed', () => {})
async function waitFor(fn, label) {
  const until = Date.now() + 15000
  while (Date.now() < until) { if (fn()) return; await new Promise(resolve => setTimeout(resolve, 50)) }
  throw Error(`${label}: ${native.snapshot()}`)
}
app.whenReady().then(async () => {
  sentinel = http.createServer((_req, res) => { forbidden++; res.end() })
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve))
  mediaServer = http.createServer((req, res) => {
    if (req.url === '/embed') {
      embeds++
      if (redirectEmbed) { res.writeHead(302, { Location: `http://127.0.0.1:${sentinel.address().port}/redirected` }); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(`<!doctype html><html><body style="margin:0"><video id="v" muted playsinline width="320" height="180" src="/media.mp4"></video><script>
        fetch('http://127.0.0.1:${sentinel.address().port}/blocked').catch(()=>{});
        const v=document.getElementById('v');let sent=false;
        v.addEventListener('timeupdate',()=>{if(!sent&&v.currentTime>0.5){sent=true;fetch('/playing');v.pause()}});v.play().catch(()=>{});
      </script></body></html>`); return
    }
    if (req.url === '/playing') { played++; res.writeHead(204); res.end(); return }
    if (req.url === '/media.mp4') {
      media++; const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
      const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
      if (start > end || start >= bytes.length) { res.writeHead(416); res.end(); return }
      res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) })
      res.end(bytes.subarray(start, end + 1)); return
    }
    res.writeHead(404); res.end()
  })
  await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve))
  wrapper = http.createServer((req, res) => {
    if (req.url !== `/v1/${token}/index.html`) { res.writeHead(404); res.end(); return }
    wrappers++; res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    res.end(`<!doctype html><iframe src="http://127.0.0.1:${mediaServer.address().port}/embed" style="border:0;width:320px;height:180px" allow="autoplay"></iframe>`)
  })
  await new Promise(resolve => wrapper.listen(0, '127.0.0.1', resolve))
  win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.join(__dirname, 'native-ui-smoke-preload.cjs')
  } })
  await win.loadURL('data:text/html,<html><body><div id="app"></div>Offline embed experiment</body></html>')
  assert.equal(release.attach(win.getNativeWindowHandle()), true)
  assert.throws(() => release.loadWrapper('https://www.youtube.com/', '[]'), /Invalid embed source/)
  assert.throws(() => release.loadWrapper(`http://127.0.0.1:${wrapper.address().port}/v1/${token}/index.html`, '[]', mediaServer.address().port), /Invalid embed source/)
  release.destroy()
  assert.throws(() => native.attach(Buffer.alloc(0)), /handle/)
  assert.equal(native.attach(win.getNativeWindowHandle()), true)
  assert.equal(native.setFrame(20, 20, 320, 180), true)
  assert.equal(native.setFrame(-1, 20, 320, 180), false)
  assert.equal(native.setFrame(20, 20, 320, 180), true)
  const rules = createEmbedNetworkRules(wrapper.address().port)
  rules.push({ trigger: { 'url-filter': `^http://127[.]0[.]0[.]1:${mediaServer.address().port}/` }, action: { type: 'ignore-previous-rules' } })
  const json = JSON.stringify(rules)
  for (const invalid of ['https://www.youtube.com/', `http://127.0.0.1:${wrapper.address().port}/wrong`, `http://user@127.0.0.1:${wrapper.address().port}/v1/${token}/index.html`]) {
    assert.throws(() => native.loadWrapper(invalid, json, mediaServer.address().port), /Invalid embed source/)
  }
  native.destroy()
  const address = `http://127.0.0.1:${wrapper.address().port}/v1/${token}/index.html`
  let wrapperStops = 0
  const session = createNativeEmbedSession({
    makeWrapper: () => ({ start: async () => address, stop: () => { wrapperStops++ } }),
    adapter: { attach: handle => native.attach(handle), setFrame: (...args) => native.setFrame(...args),
      loadWrapper: url => native.loadWrapper(url, json, mediaServer.address().port), destroy: () => native.destroy() }
  })
  assert.deepEqual(await session.start('abcdefghijk', win.getNativeWindowHandle(), { x: 20, y: 20, width: 320, height: 180 }), { status: 'source-set' })
  await waitFor(() => played > 0, 'synthetic embedded video')
  assert.equal(wrappers, 1); assert.equal(embeds, 1); assert(media > 0); assert.equal(forbidden, 0)
  assert(['loaded', 'loading'].includes(native.snapshot()), 'wrapper load is not a media-ready claim')
  session.stop(); assert.equal(native.snapshot(), 'idle'); assert.equal(wrapperStops, 1)
  redirectEmbed = true
  assert.deepEqual(await session.start('abcdefghijk', win.getNativeWindowHandle(), { x: 20, y: 20, width: 320, height: 180 }), { status: 'source-set' })
  await waitFor(() => embeds === 2, 'redirect fixture')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(forbidden, 0, 'navigation redirect cannot reach a different local origin')
  assert.equal(played, 1, 'redirected iframe did not play')
  session.stop(); assert.equal(native.snapshot(), 'idle'); assert.equal(wrapperStops, 2)
  redirectEmbed = false
  const broker = createNativeEmbedBroker({ session, adapter: native,
    isAppUrl: url => url.startsWith('data:text/html,'), windowForSender: sender => BrowserWindow.fromWebContents(sender) })
  ipcMain.handle('native-test-embed-start', (event, id, frame, lease) => broker.start(event, id, frame, lease))
  ipcMain.handle('native-test-embed-stop', (event, lease) => broker.stop(event, lease))
  ipcMain.handle('native-test-embed-frame', (event, lease, frame) => broker.frame(event, lease, frame))
  ipcMain.handle('native-test-embed-snapshot', (event, lease) => broker.snapshot(event, lease))
  const call = script => win.webContents.executeJavaScript(script)
  await call(fs.readFileSync(path.resolve(__dirname, '../../.cache/native-embed-fixture/renderer.js'), 'utf8'))
  await waitFor(() => played === 2, 'Vue-to-experimental-addon fixture')
  assert.deepEqual(await call('window.nativeEmbedSmoke.events'), ['source-set'])
  assert.equal(forbidden, 0)
  await call('window.nativeEmbedSmoke.unmount()')
  await waitFor(() => native.snapshot() === 'idle', 'Vue experimental addon cleanup')
  assert.equal(wrapperStops, 3)
  wrapper.close(); mediaServer.close(); sentinel.close(); win.destroy(); clearTimeout(watchdog)
  console.log('Offline experimental embed addon, single session, network rules and synthetic playback passed')
  app.exit(0)
}).catch(error => {
  console.error(`Embed experiment failed: ${error.message}; wrappers=${wrappers}; embeds=${embeds}; media=${media}; played=${played}; forbidden=${forbidden}`)
  try { native.destroy(); wrapper?.close(); mediaServer?.close(); sentinel?.close(); win?.destroy() } catch {}
  clearTimeout(watchdog); app.exit(1)
})
