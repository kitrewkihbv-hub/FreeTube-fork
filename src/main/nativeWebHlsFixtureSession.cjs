// Offline-only wiring for the single WebKit -> solver -> loopback -> AVPlayer
// experiment. Not packaged or connected to the production player. All supplied
// dependencies are trusted main-process components; none are renderer IPC.
// The synthetic fixture does not establish that any piece is safe for live use.
const { resolveWebKitHls } = require('./nativeWebHlsResolver.cjs')
const { createLoopbackHlsProxy } = require('./nativeLoopbackHlsProxy.cjs')
const { createNativeSingleSourceSession } = require('./nativeSingleSourceSession.cjs')

function validLoopbackAddress(value) {
  if (typeof value !== 'string' || value.length > 256) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
      Number(url.port) >= 1 && Number(url.port) <= 65535 && !url.username && !url.password && !url.search && !url.hash &&
      /^\/v1\/[a-f0-9]{32}\/[a-f0-9]{32}\/index\.m3u8$/.test(url.pathname)
  } catch { return false }
}
function fail(code) { const error = new Error('Fixture HLS session unavailable'); error.code = code; return error }
function safeStop(proxy) { try { proxy?.stop() } catch { /* cleanup is best effort */ } }
function failureCode(status) {
  if (status === 'timeout') return 'timeout'
  if (status === 'response-too-large') return 'response-too-large'
  if (status === 'invalid-manifest') return 'hls-untrusted'
  if (status === 'network-failed') return 'request-failed'
  if (status === 'invalid-response') return 'invalid-response'
  return 'resolver-failed'
}

/** Adapter.loadLoopback must install synchronously without autoplay. */
function createWebHlsFixtureSession({ adapter, extract, fetch, solve, makeProxy = createLoopbackHlsProxy }) {
  if (!adapter || typeof adapter.attach !== 'function' || typeof adapter.loadLoopback !== 'function' ||
      typeof adapter.destroy !== 'function' || typeof extract !== 'function' || typeof fetch !== 'function' ||
      typeof solve !== 'function' || typeof makeProxy !== 'function') throw fail('invalid-input')
  let active = null
  const session = createNativeSingleSourceSession({
    adapter: {
      attach: (handle, frame) => adapter.attach(handle, frame),
      load: () => {
        if (!active || !validLoopbackAddress(active.address)) throw fail('load-failed')
        adapter.loadLoopback(active.address)
      },
      destroy: () => {
        const old = active
        active = null
        try { adapter.destroy() } finally { safeStop(old?.proxy) }
      }
    },
    resolve: async (videoId, { signal }) => {
      const result = await resolveWebKitHls(videoId, { extract, fetch, solve, signal })
      if (signal.aborted) throw fail('cancelled')
      if (result.status !== 'source-ready') throw fail(failureCode(result.status))
      const proxy = makeProxy({ rootUrl: result.manifestUrl, mapping: result.mapping, fetch })
      if (!proxy || typeof proxy.start !== 'function' || typeof proxy.stop !== 'function') throw fail('resolver-failed')
      let onAbort
      const interrupted = new Promise((_, reject) => {
        onAbort = () => { safeStop(proxy); reject(fail('cancelled')) }
        signal.addEventListener('abort', onAbort, { once: true })
      })
      try {
        if (signal.aborted) throw fail('cancelled')
        // Stop again on late startup: a misbehaving injected proxy must not be
        // allowed to retain resources after the session was cancelled.
        const starting = Promise.resolve().then(() => {
          if (signal.aborted) throw fail('cancelled')
          return proxy.start()
        }).then(address => {
          if (signal.aborted) { safeStop(proxy); throw fail('cancelled') }
          return address
        })
        const address = await Promise.race([starting, interrupted])
        if (signal.aborted || !validLoopbackAddress(address)) throw fail('resolver-failed')
        active = { proxy, address }
        return { manifestUrl: result.manifestUrl }
      } catch (error) {
        safeStop(proxy)
        throw error
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    }
  })
  return session
}
module.exports = { createWebHlsFixtureSession, validLoopbackAddress }
