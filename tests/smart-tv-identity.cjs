// SmartTube-style TV config + /tv identity contract. All data is synthetic.
const assert = require('node:assert/strict')
const { SMART_TV_VERSION, SMART_TV_USER_AGENT, parseTvIdentity, tvAttestationBody, applyTvProofToContext } = require('../src/main/smartTvIdentity.cjs')
const config = JSON.stringify({ challengeRequestKey: 'tv-request-key', WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: { jsUrl: '/s/player/hash123/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js' } })
const tv = JSON.stringify({ visitorData: 'tv-visitor', LIVING_ROOM_PO_TOKEN_ID: 'living-id=' })
const identity = parseTvIdentity(config, tv)
assert.equal(identity.requestKey, 'tv-request-key'); assert.equal(identity.visitorData, 'tv-visitor'); assert.equal(identity.livingRoomId, 'living-id='); assert.equal(identity.clientVersion, SMART_TV_VERSION)
assert.equal(new URL(identity.playerUrl).hostname, 'www.youtube.com'); assert.match(identity.playerUrl, /tv-player-es6-tcl\.js$/)
assert.equal(parseTvIdentity(config, tv.replace('living-id=', 'living-id\\u003d')).livingRoomId, 'living-id=')
assert.throws(() => parseTvIdentity(config, '{}'), /unavailable/)
assert.throws(() => parseTvIdentity(config.replace('/s/player/hash123', 'https://youtube.com.evil.example/s/player/hash123'), tv), /Untrusted/)
assert.throws(() => parseTvIdentity(config.replace('challengeRequestKey', 'otherKey'), tv), /unavailable/)
const nestedConfig = JSON.stringify({ challengeRequestKey: 'key', WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: { nested: { text: 'a } \\" {', value: 1 }, jsUrl: '/s/player/id/tv.js' } })
assert.equal(new URL(parseTvIdentity(nestedConfig, tv).playerUrl).pathname, '/s/player/id/tv.js')
assert.throws(() => parseTvIdentity(JSON.stringify({ challengeRequestKey: 'key', WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: {}, other: { jsUrl: '/s/player/id/tv.js' } }), tv), /unavailable/)
const att = tvAttestationBody()
assert.equal(att.context.client.clientName, 'TVHTML5'); assert.equal(att.context.client.clientVersion, SMART_TV_VERSION)
const proof = { kind: 'tv-session', visitorData: 'tv-visitor', livingRoomId: 'living-id=', poToken: 'tv-proof' }
const client = applyTvProofToContext({ tvAppInfo: { unrelated: true } }, proof)
assert.equal(client.visitorData, proof.visitorData); assert.equal(client.tvAppInfo.livingRoomPoTokenId, proof.livingRoomId); assert.equal(client.clientVersion, SMART_TV_VERSION); assert.equal(client.userAgent, SMART_TV_USER_AGENT)
assert.throws(() => applyTvProofToContext({}, { ...proof, kind: 'web-content' }), /Invalid/)
assert.throws(() => applyTvProofToContext({}, { ...proof, livingRoomId: '' }), /Invalid/)
console.log('SmartTube-style TV identity and proof binding tests passed')

// Exercise the actual BotGuard adapter with synthetic challenges. No request
// reaches YouTube, and no assertion here proves a real token will be accepted.
async function testTvMint() {
  const fs = require('node:fs'), vm = require('node:vm')
  const source = fs.readFileSync('src/botGuardScript.js', 'utf8').replace(/^import .*$/gm, '').replace('export default async function (', 'async function run(')
  const minted = []
  const challenge = { bgChallenge: { program: 'program', globalName: 'guard' } }
  const ctx = vm.createContext({ window: {}, URL, BotGuardClient: { create: async opts => { assert.equal(opts.program, 'program'); return { snapshot: async ({ webPoSignalOutput }) => { webPoSignalOutput.push(() => {}); return 'snapshot' } } } }, WebPoMinter: { create: async (value, signal) => { assert.equal(value.integrityToken, 'integrity'); assert.equal(typeof signal[0], 'function'); return { mintAsWebsafeString: async value => { minted.push(value); return 'session-proof' } } } }, fetch: () => { throw Error('renderer must not fetch') } })
  vm.runInContext(source, ctx)
  const snapshot = await ctx.run('', {}, {}, {}, false, false, { kind: 'tv-session', phase: 'snapshot', challenge, interpreter: 'window.loaded=true' })
  assert.equal(snapshot, 'snapshot')
  const token = await ctx.run('video-must-not-be-used', {}, {}, {}, false, false, { kind: 'tv-session', phase: 'mint', integrityToken: 'integrity', livingRoomId: 'living-id=' })
  assert.equal(token, 'session-proof'); assert.deepEqual(minted, ['living-id='])
  ctx.BotGuardClient.create = async () => ({ snapshot: async () => 'snapshot-without-signal' })
  await assert.rejects(ctx.run('', {}, {}, {}, false, false, { kind: 'tv-session', phase: 'snapshot', challenge, interpreter: 'window.loaded=true' }), /snapshot/)
  assert.equal(ctx.window.__ftTvProofSignal, undefined)
  await assert.rejects(ctx.run('', {}, {}, {}, false, false, { kind: 'tv-session', phase: 'mint', integrityToken: 'integrity', livingRoomId: 'living-id=' }), /Invalid TV/)
  await assert.rejects(ctx.run('', {}, {}, {}, false, false, null), /Invalid TV/)
}
testTvMint().then(() => console.log('Synthetic TV session proof test passed')).catch(error => { console.error(error); process.exitCode = 1 })
