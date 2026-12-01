// Unshipped native-HLS solver experiment. A dedicated sandboxed Electron
// renderer runs one solver job with a separate in-memory session, restrictive
// CSP and a web-request deny filter; these are not a complete network sandbox.
// Only use trusted, bundled solver scripts;
// input player code is untrusted. This module is not wired to live playback.
const { randomUUID } = require('node:crypto')
const { MAX_PLAYER } = require('./nativeHlsNSolver.cjs')
const SAFE_N = /^[A-Za-z0-9_-]{1,256}$/
const MAX_SOLVER_SOURCE = 1024 * 1024
const CLEANUP_TIMEOUT_MS = 1000
const html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-eval\'; connect-src \'none\'; img-src \'none\'; media-src \'none\'; frame-src \'none\'; form-action \'none\'; base-uri \'none\'">'
const documentUrl = `data:text/html,${encodeURIComponent(html)}`

function validateInput(input) {
  const request = input?.requests?.[0]
  const challenge = request?.challenges?.[0]
  return input?.type === 'player' && typeof input.player === 'string' && input.player.length > 0 &&
    Buffer.byteLength(input.player, 'utf8') <= MAX_PLAYER && Array.isArray(input.requests) && input.requests.length === 1 &&
    request?.type === 'n' && Array.isArray(request.challenges) && request.challenges.length === 1 &&
    typeof challenge === 'string' && SAFE_N.test(challenge)
}
function failure(code) { const error = new Error('Isolated HLS solver failed'); error.code = code; return error }
async function cleanupSession(isolated) {
  // Cleanup can itself stall in Electron. Bound the wait; the non-persistent
  // partition and deny filter are never reused even if cleanup doesn't finish.
  // This does not prove storage was erased or terminate a stuck operation.
  let timer
  const cleanup = Promise.allSettled([
    Promise.resolve().then(() => isolated.clearStorageData()),
    Promise.resolve().then(() => isolated.clearCache())
  ])
  try { await Promise.race([cleanup, new Promise(resolve => { timer = setTimeout(resolve, CLEANUP_TIMEOUT_MS) })]) } finally { clearTimeout(timer) }
}

function createSandboxedHlsSolver({ BrowserWindow, session, scripts, timeoutMs = 10000 }) {
  if (typeof BrowserWindow !== 'function' || typeof session?.fromPartition !== 'function' ||
      !Array.isArray(scripts) || scripts.length !== 3 || scripts.some(s => typeof s !== 'string' || !s || Buffer.byteLength(s, 'utf8') > MAX_SOLVER_SOURCE) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw failure('invalid-input')
  let busy = false
  let activeWindow = null
  let disposed = false
  let cancelActive = null

  async function solve(input, { signal } = {}) {
    if (disposed || busy || !validateInput(input)) throw failure('invalid-input')
    if (signal?.aborted) throw failure('cancelled')
    busy = true
    let isolated, timer, onAbort
    try {
      isolated = session.fromPartition(`mactube-hls-solver-${randomUUID()}`, { cache: false })
      isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
        callback({ cancel: details.url !== documentUrl || details.resourceType !== 'mainFrame' })
      })
      activeWindow = new BrowserWindow({
        show: false,
        webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false }
      })
      const win = activeWindow
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      win.webContents.on('will-redirect', event => event.preventDefault())
      win.webContents.on('will-attach-webview', event => event.preventDefault())
      const interrupted = new Promise((_, reject) => {
        cancelActive = code => reject(failure(code))
        onAbort = () => cancelActive?.('cancelled')
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => cancelActive?.('timeout'), timeoutMs)
      })
      // The document contains no caller-controlled HTML. Script execution is
      // confined to the renderer; the output wrapper exposes only a bounded n.
      const cleanInput = { type: 'player', player: input.player, requests: [{ type: 'n', challenges: [input.requests[0].challenges[0]] }] }
      const challenge = cleanInput.requests[0].challenges[0]
      const hardening = `for(const name of ['RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','WebTransport','WebSocket','EventSource','Worker','SharedWorker']){try{Object.defineProperty(globalThis,name,{value:undefined,writable:false,configurable:false})}catch{}};`
      const code = `(function(){${hardening}${scripts.join('\n')}\nconst output=jsc(${JSON.stringify(cleanInput)});` +
        `const value=output?.type==='result'&&output.responses?.[0]?.type==='result'?output.responses[0].data?.[${JSON.stringify(challenge)}]:null;` +
        `return typeof value==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(value)?value:null;})()`
      const work = (async () => {
        await win.loadURL(documentUrl)
        if (win.isDestroyed()) throw failure('cancelled')
        const value = await win.webContents.executeJavaScript(code)
        if (typeof value !== 'string' || !SAFE_N.test(value)) throw failure('failed')
        return { type: 'result', responses: [{ type: 'result', data: { [challenge]: value } }] }
      })()
      return await Promise.race([work, interrupted])
    } catch (error) {
      // Never forward the renderer exception or any script/source fragments.
      throw failure(['cancelled', 'timeout', 'invalid-input'].includes(error?.code) ? error.code : 'failed')
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      cancelActive = null
      try { if (activeWindow && !activeWindow.isDestroyed()) activeWindow.destroy() } catch { /* best-effort teardown */ }
      activeWindow = null
      if (isolated) {
        // Keep the deny filter in place for any late requests; the unique
        // non-persistent partition is never reused by another app view.
        await cleanupSession(isolated)
      }
      busy = false
    }
  }
  function dispose() {
    disposed = true
    cancelActive?.('cancelled')
    try { if (activeWindow && !activeWindow.isDestroyed()) activeWindow.destroy() } catch { /* already gone */ }
  }
  return { solve, dispose }
}
module.exports = { validateInput, createSandboxedHlsSolver }
