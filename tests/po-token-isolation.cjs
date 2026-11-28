// Exercise the real main-process queue with a fake Electron session/view.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { join } = require('node:path')

;(async () => {
  const events = []
  let redirect = false
  const mockSession = {
    setPermissionCheckHandler(fn) { assert.equal(fn(), false) },
    setPermissionRequestHandler() {}, setUserAgent() {},
    webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {}, onBeforeRequest() {} },
    async setProxy(config) { events.push(['proxy', config]) },
    async closeAllConnections() { events.push(['disconnect']) },
    async clearData() { events.push(['clear']) },
  }
  class WebContentsView {
    constructor(options) {
      assert.equal(options.webPreferences.session, mockSession)
      assert.equal(options.webPreferences.sandbox, true)
      assert.equal(options.webPreferences.contextIsolation, true)
      assert.equal(options.webPreferences.offscreen, true)
      this.webContents = {
        debugger: { attach() {}, async sendCommand() {} },
        setWindowOpenHandler(fn) { assert.equal(fn().action, 'deny') },
        on(event, fn) { if (event === 'will-navigate') { let prevented = false; fn({ preventDefault: () => { prevented = true } }); assert.equal(prevented, true) } },
        setAudioMuted() {},
        async loadURL(url) { assert.equal(url, 'https://www.youtube.com/'); events.push(['load']) },
        getURL() { return redirect ? 'https://evil.example/' : 'https://www.youtube.com/' },
        async executeJavaScript(script) { assert.ok(script.includes('video123456')); events.push(['mint']); return 'proof' },
        close() { events.push(['close']) },
      }
    }
    setBounds() {}
  }
  const session = { fromPartition(name, options) { assert.equal(name, 'potoken'); assert.equal(options.cache, false); return mockSession }, defaultSession: { getUserAgent: () => 'UA' } }
  const source = fs.readFileSync('src/main/poTokenGenerator.js', 'utf8').replace(/^import .*$/gm, '').replace('export function generatePoToken', 'function generatePoToken')
  const ctx = vm.createContext({ session, WebContentsView, readFile: async () => 'export{x as default};', join, __dirname: '/', process: { env: { NODE_ENV: 'test' } }, setTimeout, clearTimeout, URL })
  vm.runInContext(source, ctx)
  assert.equal(await ctx.generatePoToken('video123456', '{}', '{}', '{}', 'http://proxy:1234', true), 'proof')
  redirect = true
  await assert.rejects(ctx.generatePoToken('video123456', '{}', '{}', '{}', undefined, true), /different origin/)
  // Queue a third task to ensure cleanup of the failed task has completed.
  redirect = false
  assert.equal(await ctx.generatePoToken('video123456', '{}', '{}', '{}', undefined, true), 'proof')
  assert.equal(events.filter(x => x[0] === 'load').length, 3)
  assert.equal(events.filter(x => x[0] === 'mint').length, 2)
  assert.ok(events.filter(x => x[0] === 'clear').length >= 2)
  assert.equal(events.filter(x => x[0] === 'close').length, 3)
  assert.equal(events.filter(x => x[0] === 'proxy')[0][1].proxyRules, 'http://proxy:1234')
  assert.equal(events.filter(x => x[0] === 'proxy')[1][1].mode, 'system')
  console.log('Proof generator isolated-origin, cleanup, navigation and proxy tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
