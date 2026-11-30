// Experimental only: not registered with Electron IPC or included in releases.
// Owns one native view for the lifetime of one trusted top-level app document.
// Renderer messages may contain a video ID and geometry, never a native pointer
// or media URL. The Electron wiring must supply isAppUrl and windowForSender.
const { validFrame } = require('./nativeSingleSourceSession.cjs')

function createNativePlaybackBroker({ session, isAppUrl, windowForSender }) {
  let owner = null
  let sequence = 0

  function windowForEvent(event) {
    try {
      const sender = event?.sender
      if (!sender || sender.isDestroyed() || !event.senderFrame ||
          event.senderFrame !== sender.mainFrame ||
          !isAppUrl(event.senderFrame.url) || !isAppUrl(sender.getURL())) return null
      const win = windowForSender(sender)
      if (!win || win.isDestroyed() || win.webContents !== sender) return null
      return win
    } catch { return null }
  }

  function release(expectedOwner) {
    if (!owner || owner !== expectedOwner) return
    const old = owner
    owner = null
    sequence++
    for (const [target, event, listener] of old.listeners) target.removeListener(event, listener)
    // Stop before the native window is disposed; never expose native exceptions.
    try { session.stop() } catch { /* fail closed */ }
  }

  async function start(event, videoId, frame) {
    const win = windowForEvent(event)
    if (!win) return { status: 'denied' }
    if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || !validFrame(frame)) {
      return { status: 'invalid-input' }
    }
    // Current experimental addon has one global native view, not one per window.
    if (owner && owner.win !== win) return { status: 'busy' }
    if (owner) release(owner)
    const current = { win, listeners: [] }
    owner = current
    const generation = ++sequence
    const listen = (target, eventName, listener) => {
      target.on(eventName, listener)
      current.listeners.push([target, eventName, listener])
    }
    const close = () => release(current)
    // Any main-frame navigation (including SPA route changes) cancels playback.
    listen(win, 'close', close)
    listen(win.webContents, 'destroyed', close)
    listen(win.webContents, 'render-process-gone', close)
    listen(win.webContents, 'did-start-navigation', (_event, _url, _inPlace, mainFrame) => { if (mainFrame) close() })
    listen(win.webContents, 'did-navigate-in-page', (_event, _url, mainFrame) => { if (mainFrame) close() })
    try {
      // Only the main process obtains the native handle, never the renderer.
      const result = await session.start(videoId, win.getNativeWindowHandle(), frame)
      if (owner !== current || sequence !== generation) return { status: 'cancelled' }
      if (result?.status !== 'source-set') {
        release(current)
        return { status: 'unavailable' }
      }
      return { status: 'source-set' }
    } catch {
      if (owner !== current || sequence !== generation) return { status: 'cancelled' }
      release(current)
      return { status: 'unavailable' }
    }
  }

  function stop(event) {
    const win = windowForEvent(event)
    if (!win || !owner || owner.win !== win) return { status: 'denied' }
    release(owner)
    return { status: 'stopped' }
  }

  return { start, stop }
}
module.exports = { createNativePlaybackBroker }
