import { session, BrowserWindow } from 'electron'
import { formatPoFailure } from './poTokenErrors.cjs'
import { parseSmartProofHomepage } from './smartProofHomepage.cjs'
import { parseLooseJSON } from 'bgutils-js/utils'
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
    return internalGeneratePotoken(videoId, context, initialAttestationData, ytConfig, proxyUrl)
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
    }
  })

  theSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let cancel = details.resourceType === 'cspReport' || details.resourceType === 'ping'
    if (details.webContentsId === smartProofContentsId && smartProofContentsId !== undefined) {
      try {
        const url = new URL(details.url)
        const allowed = url.protocol === 'https:' && !url.username && !url.password &&
          ((url.hostname === 'www.google.com' && url.pathname.startsWith('/js/')) ||
           (url.hostname === 'www.youtube.com' && url.pathname.startsWith('/api/jnn/v1/')))
        // The challenge document is a static data URL supplied by the app.
        cancel = cancel || !(allowed || details.url.startsWith('data:text/html,'))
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

// Electron adaptation of SmartTube's paired-homepage and visitor-first Web
// proof sequence. It is not SmartTube's Android WebView or TV proof provider.
async function trySmartHomepageProof(videoId) {
  const abort = new AbortController()
  let proofWindow
  let stage = 'smart-homepage'
  try {
    const html = await boundProofOperation(async () => {
      const response = await theSession.fetch('https://www.youtube.com/', {
        credentials: 'omit',
        redirect: 'error',
        signal: abort.signal,
        headers: { 'Accept-Language': 'en-US' }
      })
      if (!response.ok) throw new Error(`Homepage request failed with status ${response.status}`)
      return response.text()
    }, 10000)
    const { config, attestation, context, visitor } = parseSmartProofHomepage(html, parseLooseJSON)
    stage = 'smart-window'
    proofWindow = new BrowserWindow({
      show: false,
      width: 1280,
      height: 720,
      webPreferences: { session: theSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false }
    })
    smartProofContentsId = proofWindow.webContents.id
    proofWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    proofWindow.webContents.on('will-navigate', event => event.preventDefault())
    proofWindow.webContents.on('will-redirect', event => event.preventDefault())
    const page = 'data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src%20%27none%27%3B%20script-src%20%27unsafe-eval%27%3B%20connect-src%20https://www.youtube.com%20https://www.google.com">'
    await boundProofOperation(() => proofWindow.loadURL(page), 8000)
    stage = 'smart-challenge'
    const args = [videoId, context, attestation, config, false, true].map(value => JSON.stringify(value)).join(',')
    const script = cachedScript.replace('FT_PARAMS', () => args)
    const wrapped = `(async () => { try { ${script} } catch (error) { return { __ftError: true, message: String(error?.message || ''), stack: String(error?.stack || ''), stage: String(error?.poStage || '') } } })()`
    const token = await boundProofOperation(() => proofWindow.webContents.executeJavaScript(wrapped), 20000)
    if (token?.__ftError) {
      const error = new Error(token.message)
      error.stack = token.stack
      error.poStage = token.stage
      throw error
    }
    if (typeof token !== 'string' || !token) throw new Error('BotGuard returned an empty proof token')
    return { poToken: token, visitorData: visitor, webClient: context.client, source: 'smarttube-homepage' }
  } catch (error) {
    console.warn(formatPoFailure(stage, error))
    return null
  } finally {
    abort.abort()
    if (proofWindow && !proofWindow.isDestroyed()) proofWindow.destroy()
    smartProofContentsId = undefined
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
