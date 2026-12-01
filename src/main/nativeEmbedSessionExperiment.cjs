// Unshipped, single-route embedded-player session. Only trusted main-process
// code may supply the native adapter or wrapper factory; no URL, port or native
// handle comes from renderer IPC. The default wrapper creates a YouTube embed
// document but does not contact YouTube itself. The native adapter must apply
// an independently reviewed WebKit network/navigation policy before live use.
const { createEmbedWrapper } = require('./nativeEmbedWrapperExperiment.cjs')
const { validFrame } = require('./nativeSingleSourceSession.cjs')
function validWrapper(value) {
  if (typeof value !== 'string' || value.length > 256) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && Number(url.port) >= 1 && Number(url.port) <= 65535 &&
      !url.username && !url.password && !url.search && !url.hash && /^\/v1\/[a-f0-9]{32}\/index\.html$/.test(url.pathname)
  } catch { return false }
}
function createNativeEmbedSession({ adapter, makeWrapper = createEmbedWrapper, timeoutMs = 10000 }) {
  if (!adapter || typeof adapter.attach !== 'function' || typeof adapter.setFrame !== 'function' || typeof adapter.loadWrapper !== 'function' ||
      typeof adapter.destroy !== 'function' || typeof makeWrapper !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new TypeError('Invalid embed session')
  let active = null
  const safeStop = wrapper => { try { wrapper?.stop() } catch { /* best effort */ } }
  function stop() {
    const old = active
    active = null
    if (!old) return
    old.cancel()
    if (old.attached) { try { adapter.destroy() } catch { /* best effort */ } }
    safeStop(old.wrapper)
  }
  async function start(videoId, handle, frame) {
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || !Buffer.isBuffer(handle) || handle.length !== 8 || !validFrame(frame)) return { status: 'invalid-input' }
    stop()
    let wrapper
    try { wrapper = makeWrapper(videoId) } catch { return { status: 'unavailable', reason: 'embed-wrapper-create' } }
    if (!wrapper || typeof wrapper.start !== 'function' || typeof wrapper.stop !== 'function') { safeStop(wrapper); return { status: 'unavailable', reason: 'embed-wrapper-create' } }
    let cancel
    const interrupted = new Promise((_, reject) => { cancel = () => reject(Error('cancelled')) })
    const current = { wrapper, cancel, attached: false }
    active = current
    let reason = 'embed-wrapper-open'
    const timer = setTimeout(() => { reason = 'embed-wrapper-timeout'; cancel() }, timeoutMs)
    try {
      // A buggy asynchronous factory may complete after cancellation; stop it
      // again rather than allowing a stale listener to survive or attach.
      const opening = Promise.resolve().then(() => {
        if (active !== current) throw Error('cancelled')
        return wrapper.start()
      }).then(address => {
        if (active !== current) { safeStop(wrapper); throw Error('cancelled') }
        return address
      })
      const address = await Promise.race([opening, interrupted])
      if (active !== current) return { status: 'cancelled' }
      reason = 'embed-wrapper-invalid'
      if (!validWrapper(address)) throw Error('invalid wrapper')
      current.attached = true
      reason = 'embed-attach'
      if (adapter.attach(handle) !== true) throw Error('attach failed')
      reason = 'embed-geometry'
      adapter.setFrame(frame.x, frame.y, frame.width, frame.height)
      reason = 'embed-source'
      adapter.loadWrapper(address) // Synchronous source assignment, not playback readiness.
      return { status: 'source-set' }
    } catch {
      if (active !== current) return { status: 'cancelled' }
      stop()
      return { status: 'unavailable', reason }
    } finally { clearTimeout(timer) }
  }
  return { start, stop }
}
module.exports = { createNativeEmbedSession, validWrapper }
