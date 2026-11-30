// Experimental native playback wiring. The caller must gate creation behind
// an explicit macOS opt-in and load only its own packaged addon. Not a fallback.
const { resolveNativeIosHls } = require('./nativeIosHlsResolver.cjs')
const { createNativeSingleSourceSession } = require('./nativeSingleSourceSession.cjs')
const { createNativePlaybackBroker } = require('./nativePlaybackBroker.cjs')

function createNativePlaybackRuntime({ native, fetch, isAppUrl, windowForSender }) {
  const adapter = {
    attach(handle, frame) {
      if (native.attach(handle) !== true) return false
      native.setFrame(frame.x, frame.y, frame.width, frame.height)
      return true
    },
    // Assigning the item must not start audio. The UI explicitly honors the
    // user's autoplay setting after AVPlayer reports it is ready.
    load(url) { native.loadHls(url) },
    destroy() { native.destroy() }
  }
  const playerSession = createNativeSingleSourceSession({
    adapter,
    resolve: (videoId, { signal }) => resolveNativeIosHls(videoId, { fetch, signal })
  })
  return createNativePlaybackBroker({ session: playerSession, adapter: native, isAppUrl, windowForSender })
}
module.exports = { createNativePlaybackRuntime }
