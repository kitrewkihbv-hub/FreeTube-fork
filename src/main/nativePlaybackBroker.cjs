// Experimental only: reached through guarded opt-in Electron IPC.
// Owns one native view for the lifetime of one trusted top-level app document.
// Renderer messages may contain a video ID and geometry, never a native pointer
// or media URL. The Electron wiring must supply isAppUrl and windowForSender.
const { validFrame, isFailureCode } = require('./nativeSingleSourceSession.cjs')

function createNativePlaybackBroker({ session, adapter, isAppUrl, windowForSender }) {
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
        return isFailureCode(result?.code) ? { status: 'unavailable', code: result.code } : { status: 'unavailable' }
      }
      current.sourceSet = true
      if (!result.metadata) return { status: 'source-set' }
      const { title, author, channelId, duration, familySafe, live } = result.metadata
      return { status: 'source-set', metadata: { title, author, channelId, duration, familySafe, live } }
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

  function activeFor(event) {
    const win = windowForEvent(event)
    return !!(win && owner && owner.win === win && owner.sourceSet === true)
  }

  function control(event, command, value) {
    if (!activeFor(event)) return { status: 'denied' }
    if (!adapter) return { status: 'unavailable' }
    try {
      switch (command) {
        case 'frame':
          if (!validFrame(value)) return { status: 'invalid-input' }
          return { status: 'ok', visible: adapter.setFrame(value.x, value.y, value.width, value.height) === true }
        case 'play': adapter.play(); break
        case 'pause': adapter.pause(); break
        case 'seek':
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 604800) return { status: 'invalid-input' }
          adapter.seek(value)
          break
        case 'volume':
          if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return { status: 'invalid-input' }
          adapter.setVolume(value)
          break
        case 'muted':
          if (typeof value !== 'boolean') return { status: 'invalid-input' }
          adapter.setMuted(value)
          break
        default: return { status: 'invalid-input' }
      }
      return { status: 'ok' }
    } catch { return { status: 'unavailable' } }
  }

  function snapshot(event) {
    if (!activeFor(event)) return { status: 'denied' }
    try {
      const state = adapter.snapshot()
      // Return primitives only, never an AVFoundation error or signed URL.
      if (![0, 1, 2].includes(state?.status) ||
          !['seconds', 'duration', 'rate', 'volume'].every(key => typeof state[key] === 'number' && Number.isFinite(state[key])) ||
          state.seconds < 0 || state.duration < 0 || state.volume < 0 || state.volume > 1 ||
          typeof state.muted !== 'boolean') return { status: 'unavailable' }
      return { status: 'ok', state: { itemStatus: state.status, seconds: state.seconds, duration: state.duration, rate: state.rate, volume: state.volume, muted: state.muted } }
    } catch { return { status: 'unavailable' } }
  }

  return { start, stop, control, snapshot }
}
module.exports = { createNativePlaybackBroker }
