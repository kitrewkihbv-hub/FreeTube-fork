// Exercise the real queued main-process generator against fake Electron APIs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { join } = require('node:path')
const { formatPoFailure } = require('../src/main/poTokenErrors.cjs')
const { parseSmartProofHomepage } = require('../src/main/smartProofHomepage.cjs')

;(async () => {
  const events = [], logs = []
  let pageFailure = false, compatFailure = false, redirect = false, failInit = true, metricsHang = false
  const mockSession = {
    setPermissionCheckHandler(fn) { assert.equal(fn(), false) },
    setPermissionRequestHandler() {}, setUserAgent(ua) { assert.doesNotMatch(ua, /Electron|MacTube/) },
    webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {}, onBeforeRequest() {} },
    async setProxy(config) { events.push(['proxy', config]) },
    async closeAllConnections() { events.push(['disconnect']) },
    async clearData() { events.push(['clear']) },
  }
  class BrowserWindow {
    constructor(options) {
      assert.equal(options.show, false); assert.equal(options.useContentSize, true); assert.equal(options.webPreferences.session, mockSession)
      assert.equal(options.webPreferences.webSecurity, true); assert.equal(options.webPreferences.nodeIntegration, false)
      assert.equal(options.webPreferences.sandbox, true); assert.equal(options.webPreferences.contextIsolation, true)
      assert.equal(options.webPreferences.offscreen, true)
      let url
      this.webContents = {
        debugger: { attach() { events.push(['attach']) }, isAttached() { return true }, detach() { events.push(['detach']) }, async sendCommand() { events.push(['metrics']); if (metricsHang) return new Promise(() => {}) } },
        setWindowOpenHandler(fn) { assert.equal(fn().action, 'deny') },
        on(event, fn) { if (event === 'will-navigate') { let prevented = false; fn({ preventDefault: () => { prevented = true } }); assert.equal(prevented, true) } if (event === 'will-redirect') { let prevented = false; const ev = { preventDefault: () => { prevented = true } }; fn(ev, 'https://www.youtube.com/ok'); assert.equal(prevented, false); fn(ev, 'https://evil.example/'); assert.equal(prevented, true) } },
        setAudioMuted() {},
        async loadURL(value) { url = value; events.push(['load', value.startsWith('https:') ? 'web' : 'compat']) },
        getURL() { return redirect ? 'https://evil.example/' : url },
        async executeJavaScript(script) {
          if (script.startsWith('typeof ytcfg')) return 'page-visitor'
          const isWeb = url.startsWith('https:')
          const scriptContext = vm.createContext({ minted: (...args) => {
            events.push(['mint', ...args])
            if (isWeb && pageFailure) { const e = new Error('Content Security Policy https://secret.example/?token=abc'); e.poStage = 'interpreter-execute'; throw e }
            if (!isWeb && compatFailure) { const e = new Error('BotGuard challenge request failed with status 403'); e.poStage = 'attestation'; throw e }
            return 'proof-for-' + args[0]
          } })
          return vm.runInContext(script, scriptContext)
        },
      }
    }
    isDestroyed() { return false }
    destroy() { events.push(['destroy']) }
  }
  const session = { fromPartition(name, options) { assert.equal(name, 'potoken'); assert.equal(options.cache, false); return mockSession }, defaultSession: { getUserAgent: () => 'Mozilla Chrome/1 Electron/45 MacTube/1' } }
  const source = fs.readFileSync('src/main/poTokenGenerator.js', 'utf8').replace(/^import .*$/gm, '').replace('export function generatePoToken', 'function generatePoToken')
  const ctx = vm.createContext({ session, BrowserWindow, formatPoFailure, readFile: async () => { if (failInit) { failInit = false; throw Error('read failure') }; return 'async function x(id,c,a,y,f){return minted(id,c.client.visitorData,f)};export{x as default};' }, join, __dirname: '/', process: { env: { NODE_ENV: 'test' } }, setTimeout, clearTimeout, URL, AbortController, parseSmartProofHomepage, parseLooseJSON: JSON.parse, console: { warn: x => logs.push(x), error: x => logs.push(x) } })
  vm.runInContext(source, ctx)
  const request = (video, proxy) => ctx.generatePoToken(video, JSON.stringify({ client: { visitorData: 'watch-visitor' } }), '{}', '{}', proxy)
  await assert.rejects(request('video123456'), /initialization/)
  assert.match(logs.join('\n'), /stage=initialization/)
  let result = await request('video123456', 'http://proxy:1234')
  assert.equal(result.poToken, 'proof-for-video123456'); assert.equal(result.visitorData, 'page-visitor'); assert.equal(result.source, 'youtube-page')
  assert.deepEqual(events.find(e => e[0] === 'mint').slice(1), ['video123456', 'page-visitor', true])
  pageFailure = true
  result = await request('video234567')
  assert.equal(result.poToken, 'proof-for-video234567'); assert.equal(result.visitorData, 'watch-visitor'); assert.equal(result.source, 'compatibility')
  assert.deepEqual(events.filter(e => e[0] === 'mint').slice(-2).map(e => e.slice(1)), [['video234567', 'page-visitor', true], ['video234567', 'watch-visitor', false]])
  assert.match(logs.join('\n'), /stage=youtube-page-challenge; step=interpreter-execute; category=content security policy/)
  assert.doesNotMatch(logs.join('\n'), /secret\.example|token=abc|page-visitor|watch-visitor/)
  compatFailure = true
  await assert.rejects(request('video345678'), /compatibility-challenge/)
  assert.match(logs.join('\n'), /stage=compatibility-challenge; step=attestation; category=HTTP 403/)
  pageFailure = false; compatFailure = false; redirect = true
  result = await request('video456789')
  assert.equal(result.source, 'compatibility')
  assert.match(logs.join('\n'), /unexpected redirect/)
  assert.ok(events.filter(e => e[0] === 'clear').length >= 3)
  assert.equal(events.filter(e => e[0] === 'destroy').length, 4)
  assert.equal(events.filter(e => e[0] === 'proxy')[0][1].proxyRules, 'http://proxy:1234')
  assert.equal(events.filter(e => e[0] === 'proxy')[1][1].mode, 'system')
  // Reproduce the reported timeout: viewport emulation hangs, but proof
  // generation proceeds after the command is bounded and detached.
  redirect = false
  metricsHang = true
  const realTimer = setTimeout
  ctx.setTimeout = (fn, ms) => realTimer(fn, ms === 5000 ? 10 : ms)
  const eventStart = events.length
  result = await request('video567890')
  assert.equal(result.source, 'youtube-page')
  const names = events.slice(eventStart).map(e => e[0])
  assert.ok(names.indexOf('load') < names.indexOf('attach'), 'load before debugger setup')
  assert.ok(names.indexOf('detach') < names.indexOf('mint'), 'detach hung debugger before minting')
  assert.match(logs.join('\n'), /stage=window-metrics; category=timeout/)
  metricsHang = false
  // A hung cleanup must not strand the queue or reuse a potentially dirty session.
  await ctx.enqueueAsyncFunction(async () => {})
  redirect = false
  ctx.setTimeout = (fn, ms) => realTimer(fn, ms === 6000 ? 10 : ms)
  mockSession.closeAllConnections = () => new Promise(() => {})
  const first = await request('video567890')
  assert.equal(first.source, 'youtube-page')
  const before = events.filter(e => e[0] === 'mint').length
  await assert.rejects(request('video678901'), /could not be safely reset/)
  assert.equal(events.filter(e => e[0] === 'mint').length, before, 'do not reuse a session after cleanup timeout')
  assert.match(logs.join('\n'), /stage=cleanup/)
  // Timeout in initialization or proxy setup must not start cleanup while a
  // session mutation might still be in flight, nor block subsequent callers.
  for (const operation of ['init', 'proxy']) {
    const calls = []
    const stuck = new Promise(() => {})
    const isolatedSession = {
      ...mockSession,
      setProxy: () => operation === 'proxy' ? stuck : Promise.resolve(),
      closeAllConnections: async () => { calls.push('cleanup') },
      clearData: async () => { calls.push('clear') }
    }
    const isolated = vm.createContext({
      session: { ...session, fromPartition: () => isolatedSession }, BrowserWindow, formatPoFailure,
      readFile: () => operation === 'init' ? stuck : Promise.resolve('async function x(){};export{x as default};'),
      join, __dirname: '/', process: { env: { NODE_ENV: 'test' } },
      setTimeout: (fn, ms) => realTimer(fn, ms === 6000 ? 10 : ms), clearTimeout, URL, AbortController, parseSmartProofHomepage, parseLooseJSON: JSON.parse,
      console: { warn() {}, error() {} }
    })
    vm.runInContext(source, isolated)
    const run = () => isolated.generatePoToken('video123456', JSON.stringify({ client: { visitorData: 'visitor' } }), '{}', '{}')
    const one = run(), two = run()
    await assert.rejects(one, /could not be safely reset/)
    await assert.rejects(two, /could not be safely reset/)
    await isolated.enqueueAsyncFunction(async () => {})
    assert.deepEqual(calls, [], `${operation}: no concurrent cleanup of unsafe session`)
  }
  console.log('Hidden proof window, fallback, paired visitors, cleanup, error redaction and proxy tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
