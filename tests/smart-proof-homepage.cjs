// Offline checks for the in-app SmartTube-inspired Web proof attempt.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseSmartProofHomepage } = require('../src/main/smartProofHomepage.cjs')
const { formatPoFailure } = require('../src/main/poTokenErrors.cjs')
const config = { INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: 'home-version', visitorData: 'visitor-home' } }, EVENT_ID: 'paired-event' }
const attestation = { R: { bgChallenge: { program: 'program-home', globalName: 'bg', interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: 'https://www.google.com/js/test' } } } }
const html = `ytcfg.set(${JSON.stringify(config)});window.ytAtN(${JSON.stringify(attestation)})`
async function testMintSequence() {
  let script = fs.readFileSync('src/botGuardScript.js', 'utf8').replace(/^import .*$/gm, '').replace('export default async function (', 'async function run(')
  const calls = [], requests = [], window = {}
  const ctx = vm.createContext({ window, URL, BotGuardClient: { create: async options => { assert.equal(options.program, 'program-home'); return { snapshot: async ({ webPoSignalOutput }) => { webPoSignalOutput.push('signal'); return 'snapshot' } } } }, WebPoMinter: { create: async () => ({ mintAsWebsafeString: async value => { calls.push(value); return `token-${value}` } }) }, buildURL: () => 'https://www.youtube.com/api/jnn/v1/GenerateIT', GOOG_API_KEY: 'public-key', fetch: async (url, init) => { requests.push({ url, init }); return url.includes('/js/') ? { ok: true, text: async () => 'window.loaded = true' } : { ok: true, json: async () => ['integrity'] } } })
  vm.runInContext(script, ctx)
  const token = await ctx.run('video123456', config.INNERTUBE_CONTEXT, attestation, config, false, true)
  assert.equal(token, 'token-video123456'); assert.deepEqual(calls, ['visitor-home', 'video123456'])
  assert.equal(window.yt.config_.EVENT_ID, 'paired-event'); assert.equal(requests[0].init.credentials, 'omit'); assert.equal(requests[1].init.credentials, 'omit')
  const bad = structuredClone(attestation); bad.R.bgChallenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue = 'https://www.google.com.evil.test/js/test'
  await assert.rejects(ctx.run('video123456', config.INNERTUBE_CONTEXT, bad, config, false, true), /Unexpected interpreter host/)
}
async function testMainAttempt() {
  const source = fs.readFileSync('src/main/poTokenGenerator.js', 'utf8')
  const a = source.indexOf('async function trySmartHomepageProof('), b = source.indexOf('\n/**', a)
  assert.ok(a >= 0 && b > a)
  const events = [], logs = []
  let requestedScript
  class BrowserWindow {
    constructor(options) { events.push('window'); assert.equal(options.show, false); assert.equal(options.webPreferences.sandbox, true); assert.equal(options.webPreferences.nodeIntegration, false); assert.equal(options.webPreferences.session, session); this.webContents = { id: 42, setWindowOpenHandler: fn => assert.equal(fn().action, 'deny'), on() {}, executeJavaScript: async script => { requestedScript = script; events.push('mint'); return 'content-proof' } } }
    async loadURL(url) { assert.ok(url.startsWith('data:text/html,')); events.push('load') }
    isDestroyed() { return false }
    destroy() { events.push('destroy') }
  }
  const session = { fetch: async (url, options) => { assert.equal(url, 'https://www.youtube.com/'); assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error'); events.push('fetch'); return { ok: true, text: async () => html } } }
  const ctx = vm.createContext({ BrowserWindow, AbortController, theSession: session, cachedScript: 'return [FT_PARAMS]', smartProofContentsId: undefined, parseSmartProofHomepage, parseLooseJSON: JSON.parse, boundProofOperation: async work => work(), formatPoFailure, console: { warn: value => logs.push(value) } })
  vm.runInContext(source.slice(a, b), ctx)
  const result = await ctx.trySmartHomepageProof('video123456')
  assert.equal(result.poToken, 'content-proof'); assert.equal(result.visitorData, 'visitor-home'); assert.equal(result.webClient.clientVersion, 'home-version'); assert.equal(result.source, 'smarttube-homepage')
  assert.ok(requestedScript.includes('"paired-event"')); assert.ok(requestedScript.includes('"program-home"')); assert.ok(requestedScript.includes(',false,true'))
  assert.deepEqual(events, ['fetch', 'window', 'load', 'mint', 'destroy'])
  assert.equal(ctx.smartProofContentsId, undefined); assert.doesNotMatch(logs.join('\n'), /visitor-home|content-proof/)
  session.fetch = async () => ({ ok: true, text: async () => 'missing challenge' })
  assert.equal(await ctx.trySmartHomepageProof('video123456'), null)
  assert.match(logs.join('\n'), /stage=smart-homepage/)
}
async function testChallengeNetworkPolicy() {
  const source = fs.readFileSync('src/main/poTokenGenerator.js', 'utf8')
  const a = source.indexOf('async function sharedInit()'), b = source.indexOf('\n// Electron adaptation', a)
  assert.ok(a >= 0 && b > a)
  let handler, headersHandler
  const isolated = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setUserAgent() {}, webRequest: { onBeforeSendHeaders() {}, onHeadersReceived(_filter, callback) { headersHandler = callback }, onBeforeRequest(_filter, callback) { handler = callback } } }
  const { TV_PROOF_PAGE_URL } = require('../src/main/tvProofOrigin.cjs')
  const ctx = vm.createContext({ session: { fromPartition: () => isolated, defaultSession: { getUserAgent: () => 'Mozilla Electron/1' } }, theSession: null, cachedScript: null, smartProofContentsId: 42, smartProofIsTv: false, TV_PROOF_PAGE_URL, URL, process: { env: {} }, __dirname: '/', join: () => '/', readFile: async () => 'async function x(){};export{x as default};' })
  vm.runInContext(source.slice(a, b), ctx)
  await ctx.sharedInit()
  let callbackCalled = false
  headersHandler({ responseHeaders: undefined }, () => { callbackCalled = true })
  assert.equal(callbackCalled, true, 'Electron callback must run even when headers are missing')
  const allowed = (url, id = 42, resourceType = 'xhr') => { let result; handler({ url, webContentsId: id, resourceType }, value => { result = value }); return !result.cancel }
  assert.equal(allowed('https://www.google.com/js/interpreter'), true)
  assert.equal(allowed('https://www.youtube.com/api/jnn/v1/GenerateIT'), true)
  assert.equal(allowed('https://www.google.com.evil.test/js/interpreter'), false)
  assert.equal(allowed('http://localhost/private'), false)
  assert.equal(allowed('https://www.youtube.com/youtubei/v1/player'), false)
  assert.equal(allowed('https://www.youtube.com/youtubei/v1/att/get'), false)
  ctx.smartProofIsTv = true
  assert.equal(allowed(TV_PROOF_PAGE_URL, 42, 'mainFrame'), true)
  assert.equal(allowed(TV_PROOF_PAGE_URL, 42, 'xhr'), false)
  assert.equal(allowed('https://www.youtube.com/', 42, 'mainFrame'), false)
  assert.equal(allowed('https://www.youtube.com/?other', 42, 'mainFrame'), false)
  assert.equal(allowed('data:text/html,unexpected', 42, 'mainFrame'), false)
  assert.equal(allowed('https://www.youtube.com/youtubei/v1/att/get'), false)
  assert.equal(allowed('https://www.google.com/js/interpreter'), false)
  assert.equal(allowed('https://www.youtube.com/api/jnn/v1/GenerateIT'), false)
  assert.equal(allowed('https://www.youtube.com/youtubei/v1/player'), false)
  assert.equal(allowed('https://www.youtube.com/youtubei/v1/player', 77), true, 'legacy window remains separate')
  assert.equal(allowed('https://www.youtube.com/api/jnn/v1/GenerateIT', 42, 'ping'), false)
}
;(async () => {
  const pair = parseSmartProofHomepage(html, JSON.parse)
  assert.equal(pair.config.EVENT_ID, 'paired-event'); assert.equal(pair.attestation.R.bgChallenge.program, 'program-home'); assert.equal(pair.visitor, 'visitor-home')
  assert.throws(() => parseSmartProofHomepage('no matching data', JSON.parse), /unavailable/)
  assert.throws(() => parseSmartProofHomepage(html.replace('"WEB"', '"IOS"'), JSON.parse), /unavailable/)
  const failedDataUrl = formatPoFailure('smart-window', new Error('ERR_FAILED (-2) loading data:text/html,<meta http-equiv="Content-Security-Policy" content="secret">'))
  assert.match(failedDataUrl, /category=navigation failed/)
  assert.doesNotMatch(failedDataUrl, /secret|data:text/)
  const diagnostic = formatPoFailure('smart-window', new Error('ERR_ABORTED (-3) loading https://private.example/?token=secret'))
  assert.match(diagnostic, /category=navigation aborted/); assert.doesNotMatch(diagnostic, /private\.example|token=secret/)
  await testMintSequence(); await testMainAttempt(); await testChallengeNetworkPolicy()
  console.log('In-app paired homepage and visitor-first Web proof tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
