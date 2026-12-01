// Offline smoke of the unshipped loopback-only compile option. This binary is
// never produced by the packaging build; it contains no fixture-only exports.
const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const native = require(path.resolve(process.env.NATIVE_PLAYER_EXPERIMENT))
const watchdog = setTimeout(() => { console.error('Loopback experiment smoke timed out'); app.exit(1) }, 20000)
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  assert.equal(typeof native.loadExperimentalLoopback, 'function')
  for (const name of ['loadFile', 'loadLocalHls', 'loadFixtureProxy', 'fixtureProxyStats', 'fixturePlayerErrors', 'fixtureProxyTrace', 'hasDecodedFrame']) assert.equal(native[name], undefined)
  const win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await win.loadURL('data:text/html,<html><body>Offline native loopback smoke</body></html>')
  native.attach(win.getNativeWindowHandle())
  native.setFrame(20, 20, 320, 180)
  const a = 'a'.repeat(32), b = 'b'.repeat(32)
  for (const invalid of [
    'http://127.0.0.1:1234/fixture.m3u8',
    `http://localhost:1234/v1/${a}/${b}/index.m3u8`,
    `http://127.0.0.1:1234/v1/${a}/${b}/indexXm3u8`,
    `http://127.0.0.1:1234/v1/${a}/${b}/index.m3u8?x=1`,
    `http://127.0.0.1:1234/v1/${a}/${b}/index.m3u8\0ignored`
  ]) assert.throws(() => native.loadExperimentalLoopback(invalid), /Invalid experimental HLS source/)
  native.destroy(); win.destroy(); clearTimeout(watchdog)
  console.log('Unshipped loopback-only native addon isolation and input smoke passed')
  app.exit(0)
}).catch(error => { console.error(`Loopback experiment smoke failed: ${error.message}`); clearTimeout(watchdog); app.exit(1) })
