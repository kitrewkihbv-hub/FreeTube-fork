// Experimental single-route embed wiring. Caller must gate this behind a
// separate, explicit test-app marker. It never accesses the account or Electron
// cookie stores. The native WebKit policy remains experimental and is not a
// complete network sandbox; live YouTube compatibility is unverified.
const { createNativeEmbedSession } = require('./nativeEmbedSessionExperiment.cjs')
const { createNativeEmbedBroker } = require('./nativeEmbedBrokerExperiment.cjs')
const { createEmbedNetworkRules } = require('./nativeEmbedNetworkPolicyExperiment.cjs')

function createNativeEmbedRuntime({ native, isAppUrl, windowForSender }) {
  if (!native || typeof native.attach !== 'function' || typeof native.setFrame !== 'function' ||
      typeof native.loadWrapper !== 'function' || typeof native.snapshot !== 'function' || typeof native.destroy !== 'function') throw new TypeError('Invalid native embed adapter')
  const adapter = {
    attach: handle => native.attach(handle),
    setFrame: (x, y, width, height) => native.setFrame(x, y, width, height),
    loadWrapper(address) {
      // The session has already validated its own generated loopback URL.
      // Content rules are built here, never supplied by the renderer.
      const port = Number(new URL(address).port)
      native.loadWrapper(address, JSON.stringify(createEmbedNetworkRules(port)))
    },
    snapshot: () => native.snapshot(),
    destroy: () => native.destroy()
  }
  const session = createNativeEmbedSession({ adapter })
  return createNativeEmbedBroker({ session, adapter, isAppUrl, windowForSender })
}
module.exports = { createNativeEmbedRuntime }
