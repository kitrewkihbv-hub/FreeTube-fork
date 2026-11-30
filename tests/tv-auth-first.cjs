// Signed-in-first TV candidate selection. Synthetic responses only; no network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { withPlaybackTimeout } = require('../src/renderer/helpers/player/smartPlayback.cjs')
const { directStreamQuality } = require('../src/renderer/helpers/player/directClientSelection.cjs')
const source = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
const a = source.indexOf('async function requestSmartTvCandidate(')
const b = source.indexOf('async function getSmartTvDirectInfo(', a)
assert.ok(a >= 0 && b > a)
const format = type => ({ mimeType: `${type}/mp4`, url: 'https://r1.googlevideo.com/videoplayback', initRange: {}, indexRange: {} })
const ok = { data: { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'abcdefghijk' }, streamingData: { adaptiveFormats: [format('audio'), format('video')] } } }
const bad = { data: { playabilityStatus: { status: 'LOGIN_REQUIRED' } } }
const events = [], logs = []
let scenario = 'signed-ok'
const anon = { session: { context: { client: { clientName: 'TVHTML5' } }, actions: { execute: async () => { events.push('anonymous'); return ok } } } }
const signed = { session: { actions: { execute: async () => {
  events.push('signed')
  if (scenario === 'failure') throw Error('secret signed URL')
  if (scenario === 'signout') ctx.accountSessionGeneration++
  if (scenario === 'live') return { data: { ...ok.data, videoDetails: { ...ok.data.videoDetails, isLiveContent: true } } }
  if (scenario === 'wrong-video') return { data: { ...ok.data, videoDetails: { videoId: 'other' } } }
  return scenario === 'bad' ? bad : ok
} } } }
const ctx = vm.createContext({
  withPlaybackTimeout, directStreamQuality, accountSessionGeneration: 1,
  createAuthenticatedTvPlayer: async () => { events.push('auth'); return scenario === 'signed-out' ? null : { playerTube: signed, generation: ctx.accountSessionGeneration } },
  console: { warn: msg => logs.push(msg) }
})
vm.runInContext(source.slice(a, b), ctx)
async function run(value, allow = true) {
  scenario = value; events.length = 0
  return ctx.requestSmartTvCandidate(anon, {}, 'abcdefghijk', allow)
}
;(async () => {
  let result = await run('signed-ok')
  assert.deepEqual(events, ['auth', 'signed']); assert.equal(result.tv, signed); assert.equal(result.signedGeneration, 1)
  for (const value of ['bad', 'failure', 'signout', 'live', 'wrong-video']) {
    result = await run(value)
    assert.deepEqual(events, ['auth', 'signed', 'anonymous'], value)
    assert.equal(result.tv, anon); assert.equal(result.signedGeneration, null)
  }
  result = await run('signed-out')
  assert.deepEqual(events, ['auth', 'anonymous']); assert.equal(result.tv, anon)
  result = await run('signed-ok', false)
  assert.deepEqual(events, ['anonymous']); assert.equal(result.tv, anon)
  assert.doesNotMatch(logs.join('\n'), /secret|googlevideo/)
  console.log('Authenticated-first TV candidate and anonymous fallback tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
