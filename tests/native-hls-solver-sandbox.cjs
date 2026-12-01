// Dependency-injected lifecycle and isolation checks, no Electron or network.
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createSandboxedHlsSolver, validateInput } = require('../src/main/nativeHlsSolverSandbox.cjs')
const input = { type: 'player', player: 'synthetic script', requests: [{ type: 'n', challenges: ['abcdef'] }] }
const scripts = ['/* synthetic a */', '/* synthetic b */', '/* synthetic c */']
function environment() {
  const windows = [], sessions = []
  let work = () => Promise.resolve('fedcba')
  const session = { fromPartition(name, options) {
    const entry = { name, options, webRequest: { onBeforeRequest: (_filter, handler) => { entry.filter = handler } },
      setPermissionRequestHandler: handler => { entry.permission = handler }, setPermissionCheckHandler: handler => { entry.permissionCheck = handler }, clearStorageData: async () => { entry.storageCleared = true }, clearCache: async () => { entry.cacheCleared = true } }
    sessions.push(entry); return entry
  } }
  class BrowserWindow {
    constructor(options) {
      this.options = options; this.destroyed = false; this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = handler => { this.openHandler = handler }
      this.webContents.executeJavaScript = code => { this.code = code; return work() }
      windows.push(this)
    }
    async loadURL(url) { this.url = url }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
  }
  return { BrowserWindow, session, sessions, windows, setWork: fn => { work = fn } }
}
async function test() {
  assert.equal(validateInput(input), true)
  for (const invalid of [null, { ...input, player: '' }, { ...input, requests: [{ type: 'n', challenges: ['a/b'] }] }, { ...input, requests: [] }]) assert.equal(!!validateInput(invalid), false)
  const e = environment()
  const solver = createSandboxedHlsSolver({ ...e, scripts, timeoutMs: 50 })
  assert.deepEqual(await solver.solve(input), { type: 'result', responses: [{ type: 'result', data: { abcdef: 'fedcba' } }] })
  assert.equal(e.windows[0].destroyed, true)
  assert.equal(e.windows[0].options.webPreferences.sandbox, true)
  assert.equal(e.windows[0].options.webPreferences.nodeIntegration, false)
  assert.equal(e.windows[0].options.webPreferences.contextIsolation, true)
  assert.equal(e.windows[0].openHandler().action, 'deny')
  let allowed, denied
  e.sessions[0].filter({ url: e.windows[0].url, resourceType: 'mainFrame' }, result => { allowed = result.cancel })
  e.sessions[0].filter({ url: 'https://secret.invalid/', resourceType: 'xhr' }, result => { denied = result.cancel })
  assert.equal(allowed, false); assert.equal(denied, true)
  let permission; e.sessions[0].permission(null, 'media', result => { permission = result }); assert.equal(permission, false)
  assert.equal(e.sessions[0].permissionCheck(null, 'media'), false)
  assert.equal(e.sessions[0].storageCleared, true); assert.equal(e.sessions[0].cacheCleared, true)
  assert.equal(e.sessions[0].name.startsWith('persist:'), false)
  e.setWork(() => Promise.reject(Error('https://secret.invalid/token')))
  await assert.rejects(solver.solve(input), error => error.code === 'failed' && !error.message.includes('secret'))
  e.setWork(() => new Promise(() => {}))
  await assert.rejects(solver.solve(input), error => error.code === 'timeout')
  assert.equal(e.windows[2].destroyed, true)
  const pending = solver.solve(input)
  await Promise.resolve()
  await assert.rejects(solver.solve(input), error => error.code === 'invalid-input')
  solver.dispose()
  await assert.rejects(pending, error => error.code === 'cancelled')
  await assert.rejects(solver.solve(input), error => error.code === 'invalid-input')
  console.log('Offline isolated solver lifecycle, deny-all filter, cancellation and error redaction passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
