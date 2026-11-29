// Experimental alternative to the temporary HTTPS handler. Synthetic data
// only; not used by the application. Tests whether Chromium assigns the TV
// origin to a data document using Electron's baseURLForDataURL option.
const { app, BrowserWindow, session } = require('electron')
const timer = setTimeout(() => { console.error('Origin probe timed out'); app.exit(1) }, 90000)
// The probe has no MacTube main window to keep Electron alive between tests.
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const isolated = session.fromPartition('tv-origin-probe', { cache: false })
  const mode = process.env.ORIGIN_PROBE_CLEANUP || 'both'
  if (!['none', 'close', 'clear', 'both'].includes(mode)) throw Error('Invalid probe mode')
  isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: !details.url.startsWith('data:text/html,') })
  })
  for (let i = 0; i < 6; i++) {
    console.log(`Origin probe iteration=${i + 1}; mode=${mode}`)
    const window = new BrowserWindow({ show: false, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    try {
      await window.loadURL('data:text/html,<!doctype html><html><body></body></html>', { baseURLForDataURL: 'https://www.youtube.com/' })
      const result = await window.webContents.executeJavaScript(`(async () => {
        let networkBlocked = false
        try { await fetch('https://www.youtube.com/blocked') } catch { networkBlocked = true }
        return { origin: location.origin, networkBlocked }
      })()`)
      if (result.origin !== 'https://www.youtube.com' || !result.networkBlocked) throw Error(`origin=${result.origin === 'null' ? 'opaque' : result.origin === 'https://www.youtube.com' ? 'youtube' : 'other'}; blocked=${result.networkBlocked === true}`)
    } finally { window.destroy() }
    if (mode === 'close' || mode === 'both') await isolated.closeAllConnections()
    if (mode === 'clear' || mode === 'both') await isolated.clearData()
  }
  console.log('Origin probe passed six synthetic windows')
  clearTimeout(timer); app.exit(0)
}).catch(error => {
  // Only fixed, synthetic origin outcomes are emitted, not any remote data.
  const detail = /^origin=(?:opaque|youtube|other); blocked=(?:true|false)$/.test(error.message) ? error.message : /ERR_FAILED/.test(error.message) ? 'navigation failed' : 'other'
  console.error(`Origin probe failed: ${detail}`)
  clearTimeout(timer); app.exit(1)
})
