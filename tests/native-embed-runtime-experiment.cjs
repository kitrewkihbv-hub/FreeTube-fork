// Offline wiring and data-minimization checks for the experimental runtime.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createNativeEmbedRuntime } = require('../src/main/nativeEmbedRuntimeExperiment.cjs')
const { createEmbedNetworkRules } = require('../src/main/nativeEmbedNetworkPolicyExperiment.cjs')
async function run() {
  let attached = 0, destroyed = 0, loads = 0, observedAddress, observedRules
  const native = {
    attach(handle) { assert(Buffer.isBuffer(handle)); attached++; return true },
    setFrame() { return true },
    loadWrapper(address, rules) { loads++; observedAddress = address; observedRules = JSON.parse(rules) },
    snapshot() { return 'loading' },
    destroy() { destroyed++ }
  }
  const sender = new EventEmitter(), win = new EventEmitter()
  sender.mainFrame = { url: 'app://trusted/' }; sender.getURL = () => 'app://trusted/'; sender.isDestroyed = () => false
  win.webContents = sender; win.isDestroyed = () => false; win.getNativeWindowHandle = () => Buffer.alloc(8)
  const event = { sender, senderFrame: sender.mainFrame }
  const runtime = createNativeEmbedRuntime({ native, isAppUrl: url => url === 'app://trusted/', windowForSender: () => win })
  const lease = 'a'.repeat(32), frame = { x: 1, y: 2, width: 320, height: 180 }
  assert.deepEqual(await runtime.start(event, 'abcdefghijk', frame, lease), { status: 'source-set' })
  assert.equal(attached, 1); assert.equal(loads, 1)
  const url = new URL(observedAddress)
  assert.equal(url.hostname, '127.0.0.1'); assert(!observedAddress.includes('abcdefghijk'))
  assert.deepEqual(observedRules, createEmbedNetworkRules(Number(url.port)))
  assert.deepEqual(runtime.frame(event, lease, frame), { status: 'ok', visible: true })
  assert.deepEqual(runtime.snapshot(event, lease), { status: 'ok', phase: 'loading' })
  assert.deepEqual(runtime.snapshot(event, 'b'.repeat(32)), { status: 'denied' })
  assert.deepEqual(runtime.stop(event, lease), { status: 'stopped' }); assert.equal(destroyed, 1)
  assert.deepEqual(runtime.stop(event, lease), { status: 'denied' })
  console.log('Offline embed runtime, fixed network rules and guarded lifecycle passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
