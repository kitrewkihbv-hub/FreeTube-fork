// Exercise the actual Shaka logging and request-filter functions with mock data.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = fs.readFileSync('src/renderer/helpers/player/utils.js', 'utf8')
function extract(name, endMarker) {
  const start = source.indexOf(`export function ${name}(`)
  const end = source.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start, end).replace('export function ', 'function ')
}
const output = []
const ctx = vm.createContext({
  URL, Uint8Array,
  RequestType: { SEGMENT: 1 },
  shaka: { util: { Error: { Severity: { CRITICAL: 2 }, Category: { NETWORK: 1 }, Code: { BAD_HTTP_STATUS: 1001 } } } },
  console: { error: (...args) => output.push(args.join(' ')) }
})
vm.runInContext(extract('logShakaError', '\n/**\n * @param {string} videoId\n * @param {SponsorBlockCategory[]}', ) + '\n' + extract('requestFilter', '\nexport function stopPowerSaveBlocker'), ctx)
ctx.logShakaError({ severity: 2, category: 1, code: 1001, stack: 'SECRET-STACK', data: ['https://secret.invalid/?token=SECRET', 403, { Authorization: 'SECRET' }] }, 'test', 'video', 'SECRET-DETAILS')
assert.match(output.join('\n'), /BAD_HTTP_STATUS \(1001\); HTTP 403/)
assert.doesNotMatch(output.join('\n'), /SECRET|secret\.invalid|Authorization/)
const url = 'https://r1.googlevideo.com/videoplayback?x=1'
const request = { uris: [url], headers: { Range: 'bytes=10-19' } }
ctx.requestFilter(1, request)
ctx.requestFilter(1, request)
ctx.requestFilter(1, request)
let parsed = new URL(request.uris[0])
assert.deepEqual(parsed.searchParams.getAll('alr'), ['yes'])
assert.deepEqual(parsed.searchParams.getAll('range'), ['10-19'])
assert.equal(request.method, 'POST')
assert.equal(request.headers.Range, undefined)
const proxied = { uris: ['https://invidious.example/videoplayback?x=1'], headers: { Range: 'bytes=0-1' } }
ctx.requestFilter(1, proxied)
assert.equal(proxied.uris[0], 'https://invidious.example/videoplayback?x=1')
assert.equal(proxied.headers.Range, 'bytes=0-1')
// Every Smart direct source, not just tv-session, must keep byte-range GETs.
for (const source of ['tv-session', 'tv-samsung', 'tv-downgraded', 'visionos', 'ios', 'android-vr']) {
  const direct = { uris: [url], method: 'GET', headers: { Range: 'bytes=10-19' } }
  ctx.requestFilter(1, direct, null, true)
  ctx.requestFilter(1, direct, null, true)
  assert.equal(direct.method, 'GET', source); assert.equal(direct.uris[0], url); assert.equal(direct.headers.Range, 'bytes=10-19')
}
const watchTemplate = fs.readFileSync('src/renderer/views/Watch/Watch.vue', 'utf8')
assert.match(watchTemplate, /:direct-media="smartDirect"/, 'the source-wide direct flag reaches the player')
const component = fs.readFileSync('src/renderer/components/FtShakaVideoPlayer/FtShakaVideoPlayer.vue', 'utf8')
assert.match(component, /requestFilter\(type, request, context, props\.directMedia\)/)
const start = component.indexOf('  // Allow shaka-player to retry on potentially recoverable network errors')
const end = component.indexOf('\n  logShakaError(', start)
assert.ok(start >= 0 && end > start)
assert.doesNotMatch(component.slice(start, end), /error\.data/)
console.log('Player error redaction and repeat request-filter tests passed')
