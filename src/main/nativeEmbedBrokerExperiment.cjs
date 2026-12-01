// Unshipped embedded-player IPC broker. The only caller-supplied inputs are a
// video ID, frame geometry and an opaque per-component lease. The main process
// owns the native handle and fixed player destination. No URLs or credentials
// cross this boundary. This is not currently connected to the app.
const { validFrame } = require('./nativeSingleSourceSession.cjs')
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const LEASE = /^[a-f0-9]{32}$/
const SAFE_REASONS = new Set(['embed-wrapper-create', 'embed-wrapper-open', 'embed-wrapper-timeout', 'embed-wrapper-invalid', 'embed-attach', 'embed-geometry', 'embed-source'])

function createNativeEmbedBroker({ session, adapter, isAppUrl, windowForSender }) {
  if (!session || typeof session.start !== 'function' || typeof session.stop !== 'function' ||
      !adapter || typeof adapter.setFrame !== 'function' || typeof isAppUrl !== 'function' || typeof windowForSender !== 'function') throw new TypeError('Invalid embed broker')
  let owner = null
  function windowForEvent(event) {
    try {
      const sender = event?.sender
      if (!sender || sender.isDestroyed() || !event.senderFrame || event.senderFrame !== sender.mainFrame ||
          !isAppUrl(event.senderFrame.url) || !isAppUrl(sender.getURL())) return null
      const win = windowForSender(sender)
      return win && !win.isDestroyed() && win.webContents === sender ? win : null
    } catch { return null }
  }
  function release(current) {
    if (!current || owner !== current) return
    owner = null
    for (const [target, name, callback] of current.listeners) target.removeListener(name, callback)
    try { session.stop() } catch { /* fail closed, never return native errors */ }
  }
  async function start(event, videoId, frame, lease) {
    const win = windowForEvent(event)
    if (!win) return { status: 'denied' }
    if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId) || !validFrame(frame) || typeof lease !== 'string' || !LEASE.test(lease)) return { status: 'invalid-input' }
    if (owner && owner.win !== win) return { status: 'busy' }
    // Reusing a lease can let an obsolete component control a replacement.
    if (owner?.lease === lease) return { status: 'invalid-input' }
    release(owner)
    const current = { win, lease, listeners: [], sourceSet: false }
    owner = current
    const listen = (target, name, callback) => { target.on(name, callback); current.listeners.push([target, name, callback]) }
    const close = () => release(current)
    listen(win, 'close', close)
    listen(win.webContents, 'destroyed', close)
    listen(win.webContents, 'render-process-gone', close)
    listen(win.webContents, 'did-start-navigation', (_event, _url, _inPlace, mainFrame) => { if (mainFrame) close() })
    listen(win.webContents, 'did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) close() })
    try {
      const result = await session.start(videoId, win.getNativeWindowHandle(), frame)
      if (owner !== current) return { status: 'cancelled' }
      if (result?.status !== 'source-set') {
        release(current)
        const reason = SAFE_REASONS.has(result?.reason) ? result.reason : 'embed-start'
        return { status: 'unavailable', reason }
      }
      current.sourceSet = true
      return { status: 'source-set' } // Not a readiness or playback claim.
    } catch {
      if (owner !== current) return { status: 'cancelled' }
      release(current)
      return { status: 'unavailable' }
    }
  }
  function matching(event, lease) {
    const win = windowForEvent(event)
    return win && owner && owner.win === win && typeof lease === 'string' && LEASE.test(lease) && owner.lease === lease ? owner : null
  }
  function stop(event, lease) {
    const current = matching(event, lease)
    if (!current) return { status: 'denied' }
    release(current); return { status: 'stopped' }
  }
  function frame(event, lease, value) {
    const current = matching(event, lease)
    if (!current || !current.sourceSet) return { status: 'denied' }
    if (!validFrame(value)) return { status: 'invalid-input' }
    try { return { status: 'ok', visible: adapter.setFrame(value.x, value.y, value.width, value.height) === true } } catch { return { status: 'unavailable' } }
  }
  function snapshot(event, lease) {
    const current = matching(event, lease)
    if (!current || !current.sourceSet) return { status: 'denied' }
    try {
      const phase = adapter.snapshot?.()
      if (!['preparing', 'loading', 'loaded', 'failed'].includes(phase)) return { status: 'unavailable' }
      return { status: 'ok', phase }
    } catch { return { status: 'unavailable' } }
  }
  return { start, stop, frame, snapshot }
}
module.exports = { createNativeEmbedBroker }
