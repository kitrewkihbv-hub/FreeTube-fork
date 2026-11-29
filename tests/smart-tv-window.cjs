// Exercise TV proof orchestration with synthetic network responses and minting.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseTvIdentity, SMART_TV_VERSION, SMART_TV_USER_AGENT, tvAttestationBody } = require('../src/main/smartTvIdentity.cjs')
const { parseTvIntegrity, TV_INTEGRITY_ENDPOINTS } = require('../src/main/tvIntegrity.cjs')
const { TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT, tvProofDocument } = require('../src/main/tvProofOrigin.cjs')
const { formatPoFailure } = require('../src/main/poTokenErrors.cjs')
const config = JSON.stringify({ challengeRequestKey: 'key', WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: { jsUrl: '/s/player/hash/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js' } })
const tv = JSON.stringify({ visitorData: 'visitor', LIVING_ROOM_PO_TOKEN_ID: 'living=' })
const challenge = JSON.stringify({ bgChallenge: { program: 'program', globalName: 'guard', interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: '//www.google.com/js/test' } } })
const source = fs.readFileSync('src/main/poTokenGenerator.js', 'utf8')
const start = source.indexOf('async function internalGenerateTvPoToken('), end = source.indexOf('\n// Electron adaptation', start)
assert.ok(start >= 0 && end > start)
const events = [], logs = []
let failMint = false, maliciousInterpreter = false, failUnregister = false, primaryIntegrity = '["integrity"]', primaryStatus = 200, alternateIntegrity = '["integrity"]'
const theSession = {
  protocol: {
    handle(scheme, handler) { assert.equal(scheme, 'https'); assert.equal(handler, tvProofDocument); events.push(['protocol-on']) },
    unhandle(scheme) { assert.equal(scheme, 'https'); events.push(['protocol-off']); if (failUnregister) throw Error('SECRET CLEANUP') }
  },
  async setProxy(config) { events.push(['proxy', config]) },
  async fetch(url, options) {
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error'); assert.equal(options.bypassCustomProtocolHandlers, true)
    if (url.includes('tv_config')) { assert.equal(options.headers['User-Agent'], SMART_TV_USER_AGENT); events.push(['config']); return { ok: true, text: async () => config } }
    if (url.endsWith('/tv')) { assert.equal(options.headers['User-Agent'], SMART_TV_USER_AGENT); events.push(['tv']); return { ok: true, text: async () => tv } }
    if (url.includes('/att/get')) { assert.deepEqual(JSON.parse(options.body), tvAttestationBody()); assert.equal(options.headers['User-Agent'], TV_PROOF_USER_AGENT); events.push(['att']); return { ok: true, text: async () => maliciousInterpreter ? challenge.replace('www.google.com/js/', 'www.google.com.evil.example/js/') : challenge } }
    if (url === 'https://www.google.com/js/test') { assert.equal(options.headers['User-Agent'], TV_PROOF_USER_AGENT); events.push(['interpreter']); return { ok: true, text: async () => 'interpreter-source' } }
    if (TV_INTEGRITY_ENDPOINTS.includes(url)) {
      assert.deepEqual(JSON.parse(options.body), ['key', 'snapshot'])
      assert.equal(options.headers['x-goog-api-key'], 'public-key')
      assert.equal(options.headers.Accept, 'application/json')
      assert.equal(options.headers['User-Agent'], TV_PROOF_USER_AGENT)
      const primary = url === TV_INTEGRITY_ENDPOINTS[0]
      events.push([primary ? 'integrity' : 'alternate-integrity'])
      return { ok: !primary || primaryStatus === 200, status: primary ? primaryStatus : 200, text: async () => primary ? primaryIntegrity : alternateIntegrity }
    }
    throw Error('unexpected URL')
  }
}
class BrowserWindow {
  constructor(options) {
    assert.equal(options.show, false); assert.equal(options.webPreferences.session, theSession)
    assert.equal(options.webPreferences.sandbox, true); assert.equal(options.webPreferences.nodeIntegration, false)
    this.webContents = { id: 91, setUserAgent: ua => assert.equal(ua, TV_PROOF_USER_AGENT), setWindowOpenHandler: fn => assert.equal(fn().action, 'deny'), on() {}, executeJavaScript: async script => {
      if (script.includes('"phase":"snapshot"')) { events.push(['snapshot', script]); return 'snapshot' }
      events.push(['mint', script]); if (failMint) return { __ftError: true, message: 'HTTP status 403 secret=private', stage: 'webpo-mint' }; return 'session-token'
    } }
  }
  async loadURL(url) { assert.equal(url, TV_PROOF_PAGE_URL); events.push(['load']) }
  isDestroyed() { return false }
  destroy() { events.push(['destroy']) }
}
const ctx = vm.createContext({ BrowserWindow, theSession, parseTvIdentity, parseTvIntegrity, TV_INTEGRITY_ENDPOINTS, TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT, tvProofDocument, SMART_TV_VERSION, SMART_TV_USER_AGENT, formatPoFailure, AbortController, URL, GOOG_API_KEY: 'public-key', cachedScript: 'return [FT_PARAMS]', smartProofContentsId: undefined, smartProofIsTv: false, proofSessionUnsafe: false, boundProofOperation: async work => work(), console: { warn: line => logs.push(line) } })
vm.runInContext(source.slice(start, end), ctx)
;(async () => {
  const result = await ctx.internalGenerateTvPoToken('proxy')
  assert.equal(result.poToken, 'session-token'); assert.equal(result.visitorData, 'visitor'); assert.equal(result.livingRoomId, 'living='); assert.equal(result.kind, 'tv-session')
  assert.ok(events.find(x => x[0] === 'mint')[1].includes('"livingRoomId":"living="'))
  assert.deepEqual(events.map(x => x[0]), ['proxy', 'config', 'tv', 'att', 'interpreter', 'protocol-on', 'load', 'snapshot', 'integrity', 'mint', 'destroy', 'protocol-off'])
  assert.equal(ctx.smartProofContentsId, undefined); assert.equal(ctx.smartProofIsTv, false)
  events.length = 0; logs.length = 0
  primaryIntegrity = '[null,"SECRET_RESPONSE"]'
  const fallback = await ctx.internalGenerateTvPoToken()
  assert.equal(fallback.poToken, 'session-token')
  assert.ok(events.find(x => x[0] === 'alternate-integrity'))
  assert.ok(logs.includes('[PO-Token] stage=tv-integrity-response; endpoint=youtube; category=null-token'))
  assert.doesNotMatch(logs.join('\n'), /SECRET_RESPONSE|snapshot|living=/)
  events.length = 0; logs.length = 0
  alternateIntegrity = '{"0":"SECRET"}'
  await assert.rejects(ctx.internalGenerateTvPoToken(), /tv-integrity/)
  assert.ok(logs.includes('[PO-Token] stage=tv-integrity-response; endpoint=google; category=not-array'))
  assert.doesNotMatch(logs.join('\n'), /SECRET/)
  events.length = 0; logs.length = 0
  for (const status of [403, 429]) {
    events.length = 0; logs.length = 0
    primaryStatus = status
    await assert.rejects(ctx.internalGenerateTvPoToken(), /tv-integrity/)
    assert.ok(!events.find(x => x[0] === 'alternate-integrity'))
    assert.match(logs.join('\n'), new RegExp(`category=HTTP ${status}`))
  }
  primaryStatus = 200; primaryIntegrity = '["integrity"]'; alternateIntegrity = '["integrity"]'
  failMint = true
  await assert.rejects(ctx.internalGenerateTvPoToken(), /tv-mint/)
  assert.match(logs.join('\n'), /stage=tv-mint; step=webpo-mint; category=HTTP 403/)
  assert.doesNotMatch(logs.join('\n'), /secret|private|living=|visitor|session-token/)
  assert.equal(ctx.smartProofContentsId, undefined); assert.equal(ctx.smartProofIsTv, false)
  maliciousInterpreter = true
  await assert.rejects(ctx.internalGenerateTvPoToken(), /tv-attestation/)
  maliciousInterpreter = false; failMint = false; failUnregister = true
  await ctx.internalGenerateTvPoToken()
  assert.equal(ctx.proofSessionUnsafe, true, 'a failed protocol cleanup makes the shared session unsafe')
  assert.doesNotMatch(logs.join('\n'), /SECRET CLEANUP/)
  console.log('Synthetic isolated TV proof orchestration tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
