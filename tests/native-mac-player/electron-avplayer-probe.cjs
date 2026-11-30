// Offline native AVPlayer integration probe. No YouTube, account or real watch view.
const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const native = require(path.resolve(process.env.NATIVE_PLAYER_PROBE))
const fixture = path.resolve(__dirname, '../fixtures/synthetic-playback/video.mp4')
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
  assert.throws(() => native.loadFile('https://example.invalid/video.mp4'), /fixture/i)
  native.loadFile(fixture)
  await waitFor(() => native.snapshot().status === 1, 'ready')
  await waitFor(() => native.snapshot().seconds > 1, 'play')
  native.seek(12)
  await waitFor(() => native.snapshot().seconds > 12.25, 'seek')
  native.pause()
  await waitFor(() => native.snapshot().rate === 0, 'pause')
  native.destroy()
  assert.throws(() => native.snapshot(), /not attached/)
  assert.equal(native.attach(win.getNativeWindowHandle()), true, 'reattach after destroy')
  native.destroy()
  win.destroy(); clearTimeout(watchdog)
  console.log('Offline Electron native AVPlayer attach, playback, seek, pause and teardown passed; no YouTube.')
  app.exit(0)
}).catch(error => {
  console.error(`Native AVPlayer probe failed: ${error.message}`)
  clearTimeout(watchdog); app.exit(1)
})
