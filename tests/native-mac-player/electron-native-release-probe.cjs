// Smoke the actual non-fixture build; no remote sources are played.
const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const native = require(path.resolve(process.env.NATIVE_PLAYER_RELEASE))
const watchdog = setTimeout(() => { console.error('Release addon smoke timed out'); app.exit(1) }, 20000)
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  assert.equal(native.loadFile, undefined)
  assert.equal(native.loadLocalHls, undefined)
  assert.equal(native.loadExperimentalLoopback, undefined)
  assert.equal(native.hasDecodedFrame, undefined)
  assert.equal(native.loadFixtureProxy, undefined)
  assert.equal(native.fixtureProxyStats, undefined)
  assert.equal(native.fixturePlayerErrors, undefined)
  assert.equal(native.fixtureProxyTrace, undefined)
  const win = new BrowserWindow({ show: true, width: 640, height: 360, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  await win.loadURL('data:text/html,<html><body>Offline native addon smoke</body></html>')
  assert.equal(native.attach(win.getNativeWindowHandle()), true)
  assert.equal(native.setFrame(20, 20, 320, 180), true)
  for (const value of [
    'http://127.0.0.1:1234/fixture.m3u8',
    'file:///etc/passwd',
    'https://manifest.googlevideo.com.evil.invalid/api/manifest/hls_playlist/x',
    'https://user@manifest.googlevideo.com/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com:444/api/manifest/hls_playlist/x',
    'https://manifest.googlevideo.com/api/manifest/hls_playlist/x#fragment',
    'https://manifest.googlevideo.com/unrelated'
  ]) assert.throws(() => native.loadHls(value), /Invalid HLS/)
  assert.throws(() => native.setVolume(-1), /Invalid volume/)
  assert.throws(() => native.setVolume(1.1), /Invalid volume/)
  assert.throws(() => native.setMuted('yes'), /Invalid mute/)
  native.setVolume(0.4); native.setMuted(true)
  assert.ok(Math.abs(native.snapshot().volume - 0.4) < 0.01)
  assert.equal(native.snapshot().muted, true)
  native.setMuted(false); assert.equal(native.snapshot().muted, false)
  native.pause(); native.destroy()
  assert.throws(() => native.snapshot(), /not attached/)
  win.destroy(); clearTimeout(watchdog)
  console.log('Non-fixture native addon exports, input policy, controls and teardown passed offline')
  app.exit(0)
}).catch(error => { console.error(`Release addon smoke failed: ${error.message}`); clearTimeout(watchdog); app.exit(1) })
