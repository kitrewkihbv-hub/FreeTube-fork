import { app, BrowserWindow, ipcMain, session } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Innertube, ClientType, Constants, Player, Platform, Log } from 'youtubei.js'
import { parseLooseJSON } from 'bgutils-js/utils'
/* Electron callbacks intentionally use a result object, not an error-first convention. */
/* eslint-disable n/no-callback-literal */
import { videoId, cdnUrl, directFormat, sanitizeSearch, selectPlayable } from './backend.cjs'

// This is an independent Electron application, with its own app ID/userData.
app.setName('MacTube Backup')
app.setPath('userData', join(app.getPath('appData'), 'MacTube Backup'))
Log.setLevel()
let mainWindow
let network
let proofSession
let currentOperation

function deadline(work, ms, parent) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (parent?.aborted) controller.abort()
  else parent?.addEventListener('abort', abort, { once: true })
  let timer
  return Promise.race([
    Promise.resolve().then(() => work(controller.signal)),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Operation timed out')) }, ms)
      controller.signal.addEventListener('abort', () => reject(new Error('Operation cancelled')), { once: true })
      if (controller.signal.aborted) reject(new Error('Operation cancelled'))
    })
  ]).finally(() => { clearTimeout(timer); parent?.removeEventListener('abort', abort) })
}
function inputUrl(input) { return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url }
function allowedApi(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password &&
      ['www.youtube.com', 'youtube.com', 'music.youtube.com', 'youtubei.googleapis.com'].includes(url.hostname)
  } catch { return false }
}
function apiFetch(signal) {
  return (input, init = {}) => {
    if (!allowedApi(inputUrl(input))) return Promise.reject(new Error('Unexpected API host'))
    return network.fetch(input, { ...init, signal, credentials: 'omit', redirect: 'error' })
  }
}
function requestGuard(event) {
  return mainWindow && event.sender === mainWindow.webContents && event.senderFrame === mainWindow.webContents.mainFrame
}
function ephemeralWindow(ses) {
  const win = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false } })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  return win
}
async function browserEvaluate(code) {
  const win = ephemeralWindow(proofSession)
  try {
    return await deadline(async () => {
      await win.loadURL('data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src%20%27none%27%3B%20script-src%20%27unsafe-eval%27">')
      return await win.webContents.executeJavaScript(`new Function(${JSON.stringify(code)})()`)
    }, 6000)
  } finally { if (!win.isDestroyed()) win.destroy() }
}
Platform.shim.eval = async data => browserEvaluate(data.output)

async function getWebProof(id, signal) {
  return deadline(async inner => {
    const resp = await apiFetch(inner)('https://www.youtube.com/', { headers: { 'Accept-Language': 'en-US' } })
    if (!resp.ok) throw new Error('Homepage failed')
    const html = await resp.text()
    const rawConfig = html.match(/ytcfg\.set\(({.+?})\);/s)?.[1]
    const rawAttestation = html.match(/window\.ytAtN\(\s*({[\s\S]*?})\s*\)/)?.[1]
    if (!rawConfig || !rawAttestation) throw new Error('Homepage challenge unavailable')
    const config = JSON.parse(rawConfig)
    const visitor = config.INNERTUBE_CONTEXT?.client?.visitorData || config.VISITOR_DATA
    if (typeof visitor !== 'string' || !visitor) throw new Error('Visitor unavailable')
    const attestation = parseLooseJSON(rawAttestation)
    const js = await readFile(join(__dirname, 'proof.js'), 'utf8')
    const win = ephemeralWindow(proofSession)
    const abort = () => { if (!win.isDestroyed()) win.destroy() }
    inner.addEventListener('abort', abort, { once: true })
    try {
      await win.loadURL('data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src%20%27none%27%3B%20script-src%20%27unsafe-eval%27%3B%20connect-src%20https://www.youtube.com%20https://www.google.com">')
      await win.webContents.executeJavaScript(js)
      const args = JSON.stringify([id, visitor, attestation, config])
      const result = await win.webContents.executeJavaScript(`window.generateCompanionProof(...${args})`)
      if (result?.visitor !== visitor || typeof result.playerProof !== 'string' || !result.playerProof || typeof result.streamingProof !== 'string' || !result.streamingProof) throw new Error('Proof unavailable')
      return result
    } finally { inner.removeEventListener('abort', abort); abort() }
  }, 18000, signal)
}
async function getPlayer(signal) {
  return deadline(inner => Player.create(undefined, apiFetch(inner)), 12000, signal)
}
const config = {
  TV: { type: ClientType.TV, override: 'TV', ua: Constants.CLIENTS.TV.USER_AGENT },
  WEB: { type: ClientType.WEB, override: 'WEB', ua: undefined },
  VISIONOS: { type: ClientType.VISIONOS, override: 'VISIONOS', ua: Constants.CLIENTS.VISIONOS.USER_AGENT },
  IOS: { type: ClientType.IOS, override: 'IOS', ua: Constants.CLIENTS.IOS.USER_AGENT },
  ANDROID_VR: { type: ClientType.ANDROID_VR, override: 'ANDROID_VR', ua: Constants.CLIENTS.ANDROID_VR.USER_AGENT }
}
async function clientInfo(kind, id, base, signal) {
  const spec = config[kind]
  let proof
  if (kind === 'WEB') { try { proof = await getWebProof(id, signal) } catch { /* Try other clients if no proof/stream. */ } }
  return deadline(async inner => {
    const yt = await Innertube.create({ client_type: spec.type, user_agent: spec.ua, generate_session_locally: true, retrieve_innertube_config: false, enable_session_cache: false, retrieve_player: false, fetch: apiFetch(inner) })
    if (proof) yt.session.context.client.visitorData = proof.visitor
    const player = new Player(base.player_id, base.signature_timestamp, base.data)
    if (proof) player.po_token = proof.playerProof
    yt.session.player = player
    const info = await yt.getBasicInfo(id, { client: spec.override, ...(proof ? { po_token: proof.playerProof } : {}) })
    return { info, session: yt.session }
  }, 8000, signal)
}
async function makeMedia(info, ses, rank) {
  if (rank === 2) {
    const formats = (info.streaming_data?.adaptive_formats || []).filter(f => directFormat(f) && f.init_range && f.index_range)
    // Limit work per candidate and avoid generating a manifest from SABR-only formats.
    const audio = formats.filter(f => f.has_audio).sort((a, b) => b.bitrate - a.bitrate).slice(0, 3)
    const video = formats.filter(f => f.has_video).sort((a, b) => (b.height || 0) - (a.height || 0) || b.bitrate - a.bitrate).slice(0, 6)
    const allowed = new Set([...audio, ...video])
    const manifest = await info.toDash({ format_filter: f => !allowed.has(f), url_transformer: u => { if (!cdnUrl(u.toString())) throw new Error('Untrusted media URL'); return u } })
    return { type: 'dash', manifest }
  }
  const format = info.streaming_data.formats.find(f => f.has_audio && f.has_video && directFormat(f))
  const url = await format.decipher(ses.player)
  if (!cdnUrl(url)) throw new Error('Untrusted media URL')
  return { type: 'progressive', url }
}
async function handleSearch(value, signal) {
  const query = typeof value === 'string' ? value.trim().slice(0, 300) : ''
  if (!query) throw new Error('Enter a search term or YouTube link.')
  const direct = videoId(query)
  if (direct) return { direct }
  return deadline(async inner => {
    const yt = await Innertube.create({ generate_session_locally: true, retrieve_innertube_config: false, enable_session_cache: false, retrieve_player: false, fetch: apiFetch(inner) })
    return { items: sanitizeSearch((await yt.search(query, { type: 'video' })).results) }
  }, 10000, signal)
}
function beginOperation() { currentOperation?.abort(); currentOperation = new AbortController(); return currentOperation.signal }
function userError(error) {
  const msg = String(error?.message || '')
  if (msg.includes('timed out') || msg.includes('cancelled')) return 'The request timed out or was cancelled. Please try again.'
  if (msg.startsWith('No supported direct streams') || msg.startsWith('No more playback sources') || msg.startsWith('Enter a ')) return msg
  return 'Could not load YouTube right now. Please try again.'
}
function youtubeHeaders(headers) {
  const result = { ...headers }
  for (const key of Object.keys(result)) if (/^(origin|referer)$/i.test(key)) delete result[key]
  return { ...result, Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/' }
}
function corsHeaders(headers) {
  const result = { ...headers }
  for (const key of Object.keys(result)) {
    if (/^access-control-allow-origin$/i.test(key) || /^access-control-allow-headers$/i.test(key) || /^access-control-allow-methods$/i.test(key) || /^access-control-expose-headers$/i.test(key)) delete result[key]
  }
  return { ...result, 'Access-Control-Allow-Origin': ['*'], 'Access-Control-Allow-Headers': ['*'], 'Access-Control-Allow-Methods': ['GET, HEAD, POST, OPTIONS'], 'Access-Control-Expose-Headers': ['Content-Length, Content-Range, Accept-Ranges'] }
}
function installNetworkGuards() {
  network = session.fromPartition('backup-network', { cache: false })
  proofSession = session.fromPartition('backup-proof', { cache: false })
  for (const ses of [network, proofSession, session.defaultSession]) {
    ses.setPermissionCheckHandler(() => false)
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  }
  // The proof renderer can reach only the BotGuard interpreter and integrity endpoint.
  proofSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let allowed = details.url.startsWith('data:')
    try { const u = new URL(details.url); allowed ||= u.protocol === 'https:' && ((u.hostname === 'www.google.com' && u.pathname.startsWith('/js/')) || (u.hostname === 'www.youtube.com' && u.pathname === '/api/jnn/v1/GenerateIT')) } catch {}
    callback({ cancel: !allowed })
  })
  proofSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.google.com/js/*', 'https://www.youtube.com/api/jnn/v1/*'] }, (details, callback) => {
    callback({ requestHeaders: youtubeHeaders(details.requestHeaders) })
  })
  proofSession.webRequest.onHeadersReceived({ urls: ['https://www.google.com/js/*', 'https://www.youtube.com/api/jnn/v1/*'] }, (details, callback) => {
    callback({ responseHeaders: corsHeaders(details.responseHeaders) })
  })
  // Limit all page requests, including redirects, to the CDN and thumbnails.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    const url = details.url
    const allowed = url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:') || cdnUrl(url) || /^https:\/\/i\.ytimg\.com\//.test(url)
    callback({ cancel: !allowed })
  })
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://*.googlevideo.com/*', 'https://googlevideo.com/*'] }, (details, callback) => {
    callback({ requestHeaders: youtubeHeaders(details.requestHeaders) })
  })
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['https://*.googlevideo.com/*', 'https://googlevideo.com/*'] }, (details, callback) => {
    callback({ responseHeaders: corsHeaders(details.responseHeaders) })
  })
}
function createWindow() {
  mainWindow = new BrowserWindow({ width: 1280, height: 850, minWidth: 700, minHeight: 560, backgroundColor: '#111019', title: 'MacTube Backup', webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
  mainWindow.on('closed', () => { currentOperation?.abort(); mainWindow = null })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', event => event.preventDefault())
  mainWindow.loadFile(join(__dirname, 'index.html'))
}
app.whenReady().then(() => {
  installNetworkGuards()
  ipcMain.on('cancel', event => { if (requestGuard(event)) currentOperation?.abort() })
  ipcMain.handle('search', async (event, query) => {
    if (!requestGuard(event)) return { error: 'Request denied.' }
    const signal = beginOperation()
    try { return await handleSearch(query, signal) } catch (error) { return { error: userError(error) } }
  })
  ipcMain.handle('resolve', async (event, id, start = 0) => {
    if (!requestGuard(event)) return { error: 'Request denied.' }
    if (videoId(id) !== id || !Number.isInteger(start) || start < 0 || start >= 5) return { error: 'Invalid video or playback source.' }
    const signal = beginOperation()
    try {
      return await deadline(async inner => {
        const player = await getPlayer(inner)
        return selectPlayable({
          id,
          start,
          getInfo: (client, value) => clientInfo(client, value, player, inner),
          makeMedia,
          notify: client => { if (!inner.aborted && !event.sender.isDestroyed()) event.sender.send('progress', client) }
        })
      }, 80000, signal)
    } catch (error) { return { error: userError(error) } }
  })
  createWindow()
  // CI smoke check: exercise the packaged Electron window, preload and Shaka,
  // without making a YouTube request or asserting playback.
  if (process.env.MACTUBE_BACKUP_SMOKE === '1') {
    const timeout = setTimeout(() => app.exit(1), 20000)
    mainWindow.webContents.once('did-fail-load', () => { clearTimeout(timeout); app.exit(1) })
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const valid = await mainWindow.webContents.executeJavaScript("Boolean(window.backup && window.shaka && document.getElementById('video'))")
        console.warn(valid ? 'Companion window smoke passed' : 'Companion window smoke failed')
        clearTimeout(timeout)
        app.exit(valid ? 0 : 1)
      } catch {
        clearTimeout(timeout)
        app.exit(1)
      }
    })
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})
app.on('window-all-closed', () => { currentOperation?.abort(); if (process.platform !== 'darwin') app.quit() })
