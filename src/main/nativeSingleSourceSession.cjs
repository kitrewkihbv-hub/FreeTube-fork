// Experimental, unshipped single-source session coordinator. Native handles
// and stream URLs stay in the main process; no alternate client is scanned.
const { isTrustedHlsUrl } = require('./nativeIosHlsResolver.cjs')

// An allowlist of non-sensitive diagnostic categories, not server messages.
const failureCodes = new Set([
  'attach-failed', 'resolver-failed', 'request-failed', 'timeout', 'invalid-response',
  'response-too-large', 'playability-not-ok', 'video-mismatch', 'hls-missing',
  'hls-untrusted', 'load-failed'
])

function validFrame(frame) {
  return frame && ['x', 'y', 'width', 'height'].every(key =>
    typeof frame[key] === 'number' && Number.isFinite(frame[key]) && Math.abs(frame[key]) <= 100000) &&
    frame.width > 0 && frame.height > 0
}

/**
 * @param {{resolve: Function, adapter: {attach: Function, load: Function, destroy: Function}}} deps
 * @returns {{start: Function, stop: Function}}
 */
function createNativeSingleSourceSession({ resolve, adapter }) {
  let generation = 0
  let activeAbort = null
  let attached = false

  function stop() {
    generation++
    activeAbort?.abort()
    activeAbort = null
    if (attached) {
      attached = false
      adapter.destroy()
    }
  }

  async function start(videoId, nativeHandle, frame) {
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) ||
        !Buffer.isBuffer(nativeHandle) || nativeHandle.length !== 8 || !validFrame(frame)) {
      return { status: 'invalid-input' }
    }
    stop()
    const current = generation
    const abort = new AbortController()
    activeAbort = abort
    let stage = 'attach-failed'
    try {
      // This handle must be obtained from BrowserWindow in the main process,
      // never accepted as a renderer-provided pointer.
      attached = true
      if (adapter.attach(nativeHandle, frame) === false) throw new Error('Native player unavailable')
      stage = 'resolver-failed'
      const result = await resolve(videoId, { signal: abort.signal })
      if (current !== generation || abort.signal.aborted) return { status: 'cancelled' }
      if (!isTrustedHlsUrl(result?.manifestUrl)) {
        stage = 'hls-untrusted'
        throw new Error('Invalid native source')
      }
      // The adapter must install the source synchronously; readiness and media
      // errors are separate events, not established by assigning an item.
      stage = 'load-failed'
      adapter.load(result.manifestUrl)
      return result.metadata ? { status: 'source-set', metadata: result.metadata } : { status: 'source-set' }
    } catch (error) {
      if (current !== generation || abort.signal.aborted) return { status: 'cancelled' }
      const code = stage === 'resolver-failed' && failureCodes.has(error?.code) ? error.code : stage
      stop()
      // Never return a raw error: it may contain a URL or authentication data.
      return { status: 'unavailable', code }
    } finally {
      if (current === generation) activeAbort = null
    }
  }
  return { start, stop }
}
function isFailureCode(code) { return typeof code === 'string' && failureCodes.has(code) }
module.exports = { validFrame, createNativeSingleSourceSession, isFailureCode }
