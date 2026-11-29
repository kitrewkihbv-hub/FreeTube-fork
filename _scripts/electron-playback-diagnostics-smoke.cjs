// Offline Electron check for opt-in renderer diagnostic filtering.
const { app, BrowserWindow } = require('electron')
const { safePlaybackDiagnostic } = require('../src/main/playbackDiagnosticFilter.cjs')
const timeout = setTimeout(() => { console.error('Diagnostic smoke timed out'); app.exit(1) }, 15000)
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } })
  const received = []
  window.webContents.on('console-message', (_event, details) => {
    const safe = safePlaybackDiagnostic(details?.message)
    if (safe) received.push(safe)
  })
  await window.loadURL('data:text/html,<!doctype html><title>Offline</title>')
  await window.webContents.executeJavaScript(`console.warn('[TV-Playback] source=tv-session; selected'); console.warn('[TV-Playback] source=tv-session; selected secret');`)
  await new Promise(resolve => setTimeout(resolve, 100))
  if (received.length !== 1 || received[0] !== '[TV-Playback] source=tv-session; selected') throw Error('diagnostic filter did not receive expected safe event')
  window.destroy()
  clearTimeout(timeout)
  console.log('Electron playback diagnostic smoke passed')
  app.exit(0)
}).catch(error => { console.error('Electron playback diagnostic smoke failed:', error.message); clearTimeout(timeout); app.exit(1) })
