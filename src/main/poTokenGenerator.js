import { session, BrowserWindow } from 'electron'
import { formatPoFailure } from './poTokenErrors.cjs'
import { parseSmartProofHomepage } from './smartProofHomepage.cjs'
import { parseTvIdentity, SMART_TV_VERSION, SMART_TV_USER_AGENT } from './smartTvIdentity.cjs'
import { TV_INTEGRITY_ENDPOINTS, parseTvIntegrity } from './tvIntegrity.cjs'
import { TV_PROOF_BASE_URL, TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT } from './tvProofOrigin.cjs'
import { GOOG_API_KEY, parseLooseJSON } from 'bgutils-js/utils'
import { readFile } from 'fs/promises'
import { join } from 'path'

// A timed-out session mutation may still complete later. Fail closed instead
// of reusing the shared proof session until the app is restarted.
let proofSessionUnsafe = false
function boundProofOperation(work, ms) {
  let timer
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error('Proof operation timed out')
        error.code = 'PO_TIMEOUT'
        reject(error)
      }, ms)
    })
  ]).finally(() => clearTimeout(timer))
}

// #region queue

/**
 * This is the internal Promise object which resolves when all the tasks of the queue are done.
 * It will change any time {@linkcode enqueueAsyncFunction} is called.
 */
let queueGuardian = Promise.resolve()

/**
 * Enqueues an asynchronous function to be executed after the previous ones in the queue have finished.
 * That way the promises/asynchronous functions are executed sequentially rather than in parallel.
 *
 * @template T
 * @param {T} func
 * @param {Parameters<T>} args
 * @returns {ReturnType<T>}
 */
function enqueueAsyncFunction(func, ...args) {
  queueGuardian = queueGuardian.then(() => {
    return func(...args)
      .then(result => ({ error: false, result }), result => ({ error: true, result }))
  })

  return queueGuardian.then(({ error, result }) => {
    if (error) return Promise.reject(result)
    else return Promise.resolve(result)
  })
}

// #endregion queue

let initialized = false

/**
 * Generates a content-bound poToken (proof of origin token) using `bgutils-js`.
 * The script to generate it is `src/botGuardScript.js`
 *
 * This is intentionally split out into it's own thing, with it's own in-memory session,
 * as the BotGuard stuff accesses the global `document` and `window` objects and also requires making some requests.
 * So we definitely don't want it running in the same places as the rest of the FreeTube code with the user data.
 * @param {string} videoId
 * @param {string} context
 * @param {string} initialAttestationData
 * @param {string} ytConfig
 * @param {string|undefined} proxyUrl
 * @returns {Promise<{poToken: string, visitorData: string, source: string}>}
 */
export function generatePoToken(videoId, context, initialAttestationData, ytConfig, proxyUrl) {
  return queueProof(() => internalGeneratePotoken(videoId, context, initialAttestationData, ytConfig, proxyUrl))
}

export function generateTvPoToken(proxyUrl) {
  return queueProof(() => internalGenerateTvPoToken(proxyUrl))
}

function queueProof(work) {
  // We use a promise queue instead of running the `internalGeneratePotoken` function directly
  // so that we can reuse the same session by clearing all data
  // associated with the session before triggering generating the next PO token.

  // Electron's session objects stick around for the entire lifetime of the Electron main process,
  // holding onto OS resources such as the OS DNS resolver, so if we created a new session for each PO token generation
  // the OS will eventually complain about the resources being exhausted (e.g. too many inotify instances on Linux)

  // References
  // - https://github.com/FreeTubeApp/FreeTube/issues/8640
  // - https://github.com/electron/electron/pull/46131
  // - https://github.com/electron/electron/commit/bac2f46ba981cc1763c0485cec44813c1d07fa18
  const potokenPromise = enqueueAsyncFunction(async () => {
    if (proofSessionUnsafe) throw new Error('The proof session could not be safely reset. Restart MacTube and retry.')
    if (!initialized) {
      try {
        await boundProofOperation(sharedInit, 6000)
        initialized = true
      } catch (error) {
        if (error?.code === 'PO_TIMEOUT') proofSessionUnsafe = true
        console.error(formatPoFailure('initialization', error))
        if (proofSessionUnsafe) throw new Error('The proof session could not be safely reset. Restart MacTube and retry.', { cause: error })
        return Promise.reject(new Error('YouTube proof generation failed at initialization; see [PO-Token] diagnostics.'))
      }
    }
    return work()
  })

  // schedule the cleanup separately,
  // so that we can return the potoken without having to wait until the cleanup is done
  enqueueAsyncFunction(async () => {
    // An earlier timed-out session operation may still be running; touching
    // that session concurrently could race with it. Restart is required.
    if (proofSessionUnsafe) return
    try {
      await boundProofOperation(cleanupSession, 6000)
    } catch (error) {
      proofSessionUnsafe = true
      throw error
    }
  }).catch(error => console.warn(formatPoFailure('cleanup', error)))

  return potokenPromise
}

/** @type {import('electron').Session} */
let theSession
/** @type {string} */
let cachedScript
// The active challenge renderer has no account session or IPC. Its network
// is limited to the interpreter and integrity endpoint.
let smartProofContentsId
let smartProofIsTv = false

async function sharedInit() {
  // setup session

  theSession = session.fromPartition('potoken', { cache: false })

  theSession.setPermissionCheckHandler(() => false)
  // eslint-disable-next-line n/no-callback-literal
  theSession.setPermissionRequestHandler((webContents, permission, callback) => callback(false))

  theSession.setUserAgent(session.defaultSession.getUserAgent().split(' ').filter(part => !/Electron|MacTube|FreeTube/i.test(part)).join(' '))

  theSession.webRequest.onBeforeSendHeaders({
    urls: ['https://www.google.com/js/*', 'https://www.youtube.com/youtubei/*']
  }, ({ requestHeaders, url }, callback) => {
    if (url.startsWith('https://www.youtube.com/youtubei/')) {
      // make InnerTube requests work with the fetch function
      // InnerTube rejects requests if the referer isn't YouTube or empty
      requestHeaders.Referer = 'https://www.youtube.com/'
      requestHeaders.Origin = 'https://www.youtube.com'

      requestHeaders['Sec-Fetch-Site'] = 'same-origin'
      requestHeaders['Sec-Fetch-Mode'] = 'same-origin'
      requestHeaders['X-Youtube-Bootstrap-Logged-In'] = 'false'
    } else {
      requestHeaders['Sec-Fetch-Dest'] = 'script'
      requestHeaders['Sec-Fetch-Site'] = 'cross-site'
      requestHeaders['Accept-Language'] = '*'
    }

    // eslint-disable-next-line n/no-callback-literal
    callback({ requestHeaders })
  })

  theSession.webRequest.onHeadersReceived({ urls: ['https://*/*'] }, ({ responseHeaders }, callback) => {
    if (responseHeaders) {
      // eslint-disable-next-line n/no-callback-literal
      callback({
        responseHeaders: {
          ...responseHeaders,
          'Access-Control-Allow-Origin': ['*'],
          'Access-Control-Allow-Methods': ['GET, HEAD, POST, PUT, DELETE, CONNECT, OPTIONS, TRACE, PATCH']
        }
      })
    } else {
      // Electron requires the callback even when a response has no headers.
      // eslint-disable-next-line n/no-callback-literal
      callback({})
    }
  })

  theSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let cancel = details.resourceType === 'cspReport' || details.resourceType === 'ping'
    if (details.webContentsId === smartProofContentsId && smartProofContentsId !== undefined) {
      try {
        const url = new URL(details.url)
        const allowed = !smartProofIsTv && url.protocol === 'https:' && !url.username && !url.password &&
          ((url.hostname === 'www.google.com' && url.pathname.startsWith('/js/')) ||
           (url.hostname === 'www.youtube.com' && url.pathname.startsWith('/api/jnn/v1/')))
        // Only the exact static TV challenge document may navigate. Its base
        // origin is set by Electron; no TV renderer network is permitted.
        const tvDocument = smartProofIsTv && details.resourceType === 'mainFrame' && details.url === TV_PROOF_PAGE_URL
        cancel = cancel || !(allowed || tvDocument || (!smartProofIsTv && details.url.startsWith('data:text/html,')))
      } catch { cancel = true }
    }
    // eslint-disable-next-line n/no-callback-literal
    callback({ cancel })
  })

  // load script file

  const pathToScript = process.env.NODE_ENV === 'development'
    ? join(__dirname, '../../dist/botGuardScript.js')
    : join(__dirname, 'botGuardScript.js')

  const scriptContent = await readFile(pathToScript, 'utf-8')

  const scriptExportMatch = scriptContent.match(/export{(\w+) as default};/)

  cachedScript = scriptContent.replace(scriptExportMatch[0], `;return await ${scriptExportMatch[1]}(FT_PARAMS)`)
}

// An anonymous TV proof uses its own config key and a session ID from the same
// /tv response as the visitor. This runs in the same serialized, cleared,
// account-free session as the Web proof, never in the account partition.
async function internalGenerateTvPoToken(proxyUrl) {
  const abort = new AbortController()
  let window
  let stage = 'tv-proxy'
  try {
    try {
      await boundProofOperation(() => theSession.setProxy(proxyUrl ? { proxyRules: proxyUrl } : { mode: 'system' }), 6000)
    } catch (error) {
      if (error?.code === 'PO_TIMEOUT') proofSessionUnsafe = true
      throw error
    }
    const getText = async (url, options = {}) => boundProofOperation(async () => {
      const response = await theSession.fetch(url, {
        ...options,
        credentials: 'omit',
        redirect: 'error',
        signal: abort.signal,
        // Main-process challenge requests must not use custom protocol handlers.
        bypassCustomProtocolHandlers: true
      })
      if (!response.ok) throw new Error(`TV request failed with status ${response.status}`)
      const text = await response.text()
      if (text.length > 5_000_000) throw new Error('TV configuration unavailable')
      return text
    }, 10000)
    stage = 'tv-configuration'
    const headers = { 'User-Agent': SMART_TV_USER_AGENT, 'Accept-Language': 'en-US' }
    const [config, tv] = await Promise.all([
      getText('https://www.youtube.com/tv_config?action_get_config=true&client=lb4&theme=cl', { headers }),
      getText('https://www.youtube.com/tv', { headers })
    ])
    const identity = parseTvIdentity(config, tv)
    stage = 'tv-attestation'
    const challenge = JSON.parse(await getText('https://www.youtube.com/youtubei/v1/att/get?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': TV_PROOF_USER_AGENT, 'x-goog-api-key': GOOG_API_KEY, 'x-user-agent': 'grpc-web-javascript/0.1' },
      body: JSON.stringify({ context: { client: { clientName: 'TVHTML5', clientVersion: SMART_TV_VERSION } }, engagementType: 'ENGAGEMENT_TYPE_UNBOUND' })
    }))
    const rawUrl = challenge?.bgChallenge?.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue
    if (typeof rawUrl !== 'string') throw new Error('TV challenge interpreter unavailable')
    const interpreterUrl = new URL(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl)
    if (interpreterUrl.protocol !== 'https:' || interpreterUrl.hostname !== 'www.google.com' || interpreterUrl.port || interpreterUrl.username || interpreterUrl.password || !interpreterUrl.pathname.startsWith('/js/')) throw new Error('TV challenge interpreter unavailable')
    stage = 'tv-interpreter'
    const interpreter = await getText(interpreterUrl.toString(), { headers: { 'User-Agent': TV_PROOF_USER_AGENT } })
    // Load static data with a YouTube base origin, without installing a
    // session-wide HTTPS handler or granting network/account access.
    stage = 'tv-window-create'
    window = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: { session: theSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false }
    })
    stage = 'tv-window-setup'
    smartProofContentsId = window.webContents.id
    smartProofIsTv = true
    window.webContents.setUserAgent(TV_PROOF_USER_AGENT)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.webContents.on('will-redirect', event => event.preventDefault())
    stage = 'tv-window-load'
    try {
      await boundProofOperation(() => window.loadURL(TV_PROOF_PAGE_URL, { baseURLForDataURL: TV_PROOF_BASE_URL }), 8000)
      const origin = await boundProofOperation(() => window.webContents.executeJavaScript('location.origin'), 4000)
      if (origin !== 'https://www.youtube.com') throw new Error('TV proof origin unavailable')
    } catch (error) {
      const knownCodes = ['ERR_FAILED', 'ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_BLOCKED_BY_RESPONSE', 'ERR_INVALID_RESPONSE', 'ERR_UNKNOWN_URL_SCHEME']
      const code = String(error?.message || '').match(/\bERR_[A-Z_]+\b/)?.[0]
      console.warn(`[PO-Token] stage=tv-window-load-detail; code=${knownCodes.includes(code) ? code : 'other'}`)
      throw error
    }
    const execute = async (data, timeout) => {
      const args = ['', {}, {}, {}, false, false, data].map(value => JSON.stringify(value)).join(',')
      const script = cachedScript.replace('FT_PARAMS', () => args)
      const wrapped = `(async () => { try { ${script} } catch (error) { return { __ftError: true, message: String(error?.message || ''), stack: String(error?.stack || ''), stage: String(error?.poStage || '') } } })()`
      const result = await boundProofOperation(() => window.webContents.executeJavaScript(wrapped), timeout)
      if (result?.__ftError) {
        const error = new Error(result.message)
        error.stack = result.stack
        error.poStage = result.stage
        throw error
      }
      return result
    }
    stage = 'tv-snapshot'
    const snapshot = await execute({ kind: 'tv-session', phase: 'snapshot', challenge, interpreter }, 15000)
    if (typeof snapshot !== 'string' || !snapshot || snapshot.length > 1_000_000) throw new Error('TV challenge snapshot unavailable')
    stage = 'tv-integrity'
    let integrityToken
    const integrityRequest = {
      method: 'POST',
      headers: { 'content-type': 'application/json+protobuf', 'x-goog-api-key': GOOG_API_KEY, 'x-user-agent': 'grpc-web-javascript/0.1', Accept: 'application/json', 'User-Agent': TV_PROOF_USER_AGENT },
      body: JSON.stringify([identity.requestKey, snapshot])
    }
    // SmartTube documents both Google GenerateIT endpoints. Try the second
    // only when the first completed successfully but returned no usable token;
    // do not retry a network error or an HTTP rejection, particularly 403/429.
    for (const [index, endpoint] of TV_INTEGRITY_ENDPOINTS.entries()) {
      const result = parseTvIntegrity(await getText(endpoint, integrityRequest))
      if (result.token) {
        integrityToken = result.token
        break
      }
      // Fixed categories only; never log the response or challenge snapshot.
      console.warn(`[PO-Token] stage=tv-integrity-response; endpoint=${index === 0 ? 'youtube' : 'google'}; category=${result.category}`)
    }
    if (!integrityToken) throw new Error('TV integrity token unavailable')
    stage = 'tv-mint'
    const token = await execute({ kind: 'tv-session', phase: 'mint', integrityToken, livingRoomId: identity.livingRoomId }, 10000)
    if (typeof token !== 'string' || !token || token.length > 4096) throw new Error('BotGuard returned an empty proof token')
    return { kind: 'tv-session', poToken: token, visitorData: identity.visitorData, livingRoomId: identity.livingRoomId, playerUrl: identity.playerUrl }
  } catch (error) {
    console.warn(formatPoFailure(stage, error))
    // Do not attach untrusted remote errors to the IPC response.
    // eslint-disable-next-line preserve-caught-error
    if (proofSessionUnsafe) throw new Error('The proof session could not be safely reset. Restart MacTube and retry.')
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`YouTube TV proof generation failed at ${stage}; see [PO-Token] diagnostics.`)
  } finally {
    abort.abort()
    if (window && !window.isDestroyed()) window.destroy()
    smartProofContentsId = undefined
    smartProofIsTv = false
  }
}

// Electron adaptation of SmartTube's paired-homepage and visitor-first Web
// proof sequence. It is not SmartTube's Android WebView or TV proof provider.
async function trySmartHomepageProof(videoId) {
  const abort = new AbortController()
  let proofWindow
  let stage = 'smart-homepage'
  try {
    const getText = async (url, options = {}) => boundProofOperation(async () => {
      const response = await theSession.fetch(url, {
        ...options,
        credentials: 'omit',
        redirect: 'error',
        signal: abort.signal,
        bypassCustomProtocolHandlers: true
      })
      if (!response.ok) throw new Error(`Web proof request failed with status ${response.status}`)
      const text = await response.text()
      if (text.length > 5_000_000) throw new Error('Web challenge unavailable')
      return text
    }, 10000)
    const html = await getText('https://www.youtube.com/', { headers: { 'Accept-Language': 'en-US' } })
    const { config, attestation, context, visitor } = parseSmartProofHomepage(html, parseLooseJSON)
    const rawUrl = attestation?.R?.bgChallenge?.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue
    if (typeof rawUrl !== 'string') throw new Error('Web challenge interpreter unavailable')
    const interpreterUrl = new URL(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl)
    if (interpreterUrl.protocol !== 'https:' || interpreterUrl.hostname !== 'www.google.com' || interpreterUrl.port || interpreterUrl.username || interpreterUrl.password || !interpreterUrl.pathname.startsWith('/js/')) throw new Error('Web challenge interpreter unavailable')
    stage = 'smart-interpreter'
    const interpreter = await getText(interpreterUrl.toString())
    stage = 'smart-window'
    proofWindow = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: { session: theSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false }
    })
    // The same strict, network-free policy and YouTube base origin used for
    // TV: no account partition, credentials, IPC or renderer network access.
    smartProofContentsId = proofWindow.webContents.id
    smartProofIsTv = true
    proofWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    proofWindow.webContents.on('will-navigate', event => event.preventDefault())
    proofWindow.webContents.on('will-redirect', event => event.preventDefault())
    try {
      await boundProofOperation(() => proofWindow.loadURL(TV_PROOF_PAGE_URL, { baseURLForDataURL: TV_PROOF_BASE_URL }), 8000)
      const origin = await boundProofOperation(() => proofWindow.webContents.executeJavaScript('location.origin'), 4000)
      if (origin !== 'https://www.youtube.com') throw new Error('Web proof origin unavailable')
    } catch (error) {
      const knownCodes = ['ERR_FAILED', 'ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_BLOCKED_BY_RESPONSE', 'ERR_INVALID_RESPONSE', 'ERR_UNKNOWN_URL_SCHEME']
      const code = String(error?.message || '').match(/\bERR_[A-Z_]+\b/)?.[0]
      console.warn(`[PO-Token] stage=smart-window-load-detail; code=${knownCodes.includes(code) ? code : 'other'}`)
      throw error
    }
    const execute = async (data, timeout) => {
      const args = [videoId, {}, {}, {}, false, false, data].map(value => JSON.stringify(value)).join(',')
      const script = cachedScript.replace('FT_PARAMS', () => args)
      const wrapped = `(async () => { try { ${script} } catch (error) { return { __ftError: true, message: String(error?.message || ''), stack: String(error?.stack || ''), stage: String(error?.poStage || '') } } })()`
      const result = await boundProofOperation(() => proofWindow.webContents.executeJavaScript(wrapped), timeout)
      if (result?.__ftError) {
        const error = new Error(result.message)
        error.stack = result.stack
        error.poStage = result.stage
        throw error
      }
      return result
    }
    stage = 'smart-snapshot'
    const snapshot = await execute({ kind: 'web-homepage', phase: 'snapshot', challenge: attestation.R, interpreter, config }, 15000)
    if (typeof snapshot !== 'string' || !snapshot || snapshot.length > 1_000_000) throw new Error('Web challenge snapshot unavailable')
    stage = 'smart-integrity'
    const parsed = parseTvIntegrity(await getText(TV_INTEGRITY_ENDPOINTS[0], {
      method: 'POST',
      headers: { 'content-type': 'application/json+protobuf', 'x-goog-api-key': GOOG_API_KEY, 'x-user-agent': 'grpc-web-javascript/0.1', Accept: 'application/json', 'User-Agent': TV_PROOF_USER_AGENT },
      body: JSON.stringify(['O43z0dpjhgX20SCx4KAo', snapshot])
    }))
    if (!parsed.token) {
      console.warn(`[PO-Token] stage=smart-integrity-response; category=${parsed.category}`)
      throw new Error('Web integrity token unavailable')
    }
    stage = 'smart-mint'
    const token = await execute({ kind: 'web-homepage', phase: 'mint', integrityToken: parsed.token, visitor }, 10000)
    if (typeof token !== 'string' || !token || token.length > 4096) throw new Error('BotGuard returned an empty proof token')
    return { poToken: token, visitorData: visitor, webClient: context.client, source: 'smarttube-homepage' }
  } catch (error) {
    console.warn(formatPoFailure(stage, error))
    return null
  } finally {
    abort.abort()
    if (proofWindow && !proofWindow.isDestroyed()) proofWindow.destroy()
    smartProofContentsId = undefined
    smartProofIsTv = false
  }
}

/**
 * @param {string} videoId
 * @param {string} context
 * @param {string} initialAttestationData
 * @param {string} ytConfig
 * @param {string|undefined} proxyUrl
 * @returns {Promise<{poToken: string, visitorData: string, source: string}>}
 */
async function internalGeneratePotoken(videoId, context, initialAttestationData, ytConfig, proxyUrl) {
  let window
  let stage = 'proxy'
  const originalContext = JSON.parse(context)
  const originalVisitor = originalContext.client?.visitorData
  if (typeof originalVisitor !== 'string' || !originalVisitor) throw new Error('PO token visitor unavailable')
  try {
    try {
      await boundProofOperation(() => theSession.setProxy(proxyUrl ? { proxyRules: proxyUrl } : { mode: 'system' }), 6000)
    } catch (error) {
      if (error?.code === 'PO_TIMEOUT') proofSessionUnsafe = true
      throw error
    }
    const smartProof = await trySmartHomepageProof(videoId)
    if (smartProof) return smartProof
    stage = 'window'
    window = new BrowserWindow({
      show: false,
      width: 1920,
      height: 1080,
      useContentSize: true,
      webPreferences: {
        webSecurity: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        safeDialogs: true,
        sandbox: true,
        contextIsolation: true,
        v8CacheOptions: 'none',
        session: theSession,
        offscreen: true,
        disableBlinkFeatures: 'ElectronCSSCornerSmoothing'
      }
    })
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.on('will-redirect', (event, url) => {
      try {
        if (new URL(url).origin !== 'https://www.youtube.com') event.preventDefault()
      } catch { event.preventDefault() }
    })
    contents.setAudioMuted(true)
    // The debugger command can hang before the offscreen renderer has loaded.
    // Try the viewport override only after navigation; it is optional, so a
    // failure must not prevent the challenge from being attempted.
    let metricsAttempted = false
    const applyMetrics = async () => {
      if (metricsAttempted) return
      metricsAttempted = true
      try {
        contents.debugger.attach()
        await boundProofOperation(() => contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: 1920,
          height: 1080,
          deviceScaleFactor: 1,
          mobile: false,
          screenWidth: 1920,
          screenHeight: 1080,
          positionX: 0,
          positionY: 0,
          screenOrientation: { type: 'landscapePrimary', angle: 0 }
        }), 5000)
      } catch (error) {
        console.warn(formatPoFailure('window-metrics', error))
        try { if (contents.debugger.isAttached()) contents.debugger.detach() } catch { /* Window teardown will detach it. */ }
      }
    }

    const load = async (url, options) => {
      let timeout
      try {
        await Promise.race([
          contents.loadURL(url, options),
          new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('Page load timed out')), 8000) })
        ])
      } finally { clearTimeout(timeout) }
    }
    const mint = async (visitor, fresh) => {
      const mintContext = JSON.parse(context)
      mintContext.client.visitorData = visitor
      const script = cachedScript.replace('FT_PARAMS', () => `${JSON.stringify(videoId)},${JSON.stringify(mintContext)},${initialAttestationData},${ytConfig},${JSON.stringify(fresh)}`)
      // Catch inside the page so Electron does not replace the underlying
      // exception with the generic "Script failed to execute" message.
      const wrapped = `(async () => { try { ${script} } catch (error) { return { __ftError: true, message: String(error?.message || ''), stack: String(error?.stack || ''), stage: String(error?.poStage || '') } } })()`
      let timeout
      try {
        const result = await Promise.race([
          contents.executeJavaScript(wrapped),
          new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('Proof generation timed out')), 12000) })
        ])
        if (result?.__ftError) {
          const error = new Error(result.message)
          error.stack = result.stack
          error.poStage = result.stage
          throw error
        }
        if (typeof result !== 'string' || !result.trim()) throw new Error('BotGuard returned an empty proof token')
        return result
      } finally { clearTimeout(timeout) }
    }

    try {
      stage = 'youtube-page-load'
      await load('https://www.youtube.com/')
      if (new URL(contents.getURL()).origin !== 'https://www.youtube.com') throw new Error('Page redirected to a different origin')
      await applyMetrics()
      stage = 'youtube-page-visitor'
      let visitorTimeout
      let visitor
      try {
        visitor = await Promise.race([
          contents.executeJavaScript("typeof ytcfg !== 'undefined' ? (ytcfg.get('VISITOR_DATA') || ytcfg.get('INNERTUBE_CONTEXT')?.client?.visitorData || null) : null"),
          new Promise((resolve, reject) => { visitorTimeout = setTimeout(() => reject(new Error('Page visitor timed out')), 4000) })
        ])
      } finally { clearTimeout(visitorTimeout) }
      if (typeof visitor !== 'string' || !visitor) throw new Error('Page visitor unavailable')
      stage = 'youtube-page-challenge'
      const poToken = await mint(visitor, true)
      return { poToken, visitorData: visitor, source: 'youtube-page' }
    } catch (error) {
      console.warn(formatPoFailure(stage, error))
      // Build 41's embedded challenge path is retained as a compatibility
      // fallback, bound to the original visitor. It is not a real origin.
      stage = 'compatibility-page-load'
      await load('data:text/html,<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>', {
        baseURLForDataURL: 'https://www.youtube.com/'
      })
      await applyMetrics()
      stage = 'compatibility-challenge'
      const poToken = await mint(originalVisitor, false)
      return { poToken, visitorData: originalVisitor, source: 'compatibility' }
    }
  } catch (error) {
    console.error(formatPoFailure(stage, error))
    if (proofSessionUnsafe) throw new Error('The proof session could not be safely reset. Restart MacTube and retry.', { cause: error })
    // Do not send potentially sensitive errors over IPC or expose them in UI.
    return Promise.reject(new Error(`YouTube proof generation failed at ${stage}; see [PO-Token] diagnostics.`))
  } finally {
    if (window && !window.isDestroyed()) window.destroy()
  }
}

async function cleanupSession() {
  if (!theSession) return
  await theSession.closeAllConnections()
  await theSession.clearData()
}
