// Offline synthetic HLS n-mapping contract. No live player JS or network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { findHlsChallenge, solveHlsN, MAX_PLAYLIST, MAX_PLAYER } = require('../src/main/nativeHlsNSolver.cjs')
const masterUrl = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic?signature=fake'
const variant = 'https://manifest.googlevideo.com/api/manifest/hls_variant/n/abcdef/index.m3u8'
const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\n${variant}\n`
const player = `(function(){function Box(url,s,sig){this.v={}} Box.prototype.set=function(k,v){this.v[k]=v};Box.prototype.get=function(k){return this.v[k]};Box.prototype.transform=function(){this.v.n=this.v.n.split('').reverse().join('')};function Factory(url,s,sig){var box=new Box();box.set("alr","yes");return box}var cfg={signatureTimestamp:12345001};}).call(this);`
const dir = 'src/renderer/helpers/player/tv-solver/'
const [meriyah, astring, core] = ['meriyah-6.1.4.min.txt', 'astring-1.9.0.min.txt', 'yt.solver.core.txt'].map(name => fs.readFileSync(dir + name, 'utf8'))
const sandboxSolve = input => JSON.parse(vm.runInNewContext(`${meriyah}\n${astring}\n${core}\nJSON.stringify(jsc(${JSON.stringify(input)}))`, { URL }, { timeout: 10000 }))
async function test() {
  assert.deepEqual(findHlsChallenge(master, masterUrl), { status: 'challenge', value: 'abcdef' })
  assert.deepEqual(findHlsChallenge('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/n/abc/index.m3u8', masterUrl), { status: 'challenge', value: 'abc' })
  assert.deepEqual(findHlsChallenge('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com/variant', masterUrl), { status: 'no-challenge' })
  assert.deepEqual(findHlsChallenge('#EXTM3U\n#EXT-X-ENDLIST', masterUrl), { status: 'no-variant' })
  for (const invalid of [
    '#EXTM3U\n#EXT-X-DEFINE:NAME="x",VALUE="bad"\n#EXT-X-STREAM-INF:BANDWIDTH=1\n{$x}',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com.evil.invalid/n/abc/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttp://manifest.googlevideo.com/n/abc/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://u@manifest.googlevideo.com/n/abc/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com/n/a%2Fb/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com/n/a/x/n/b/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://manifest.googlevideo.com/n/a/n/b/x',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n/n/abc/x\n#EXT-X-DEFINE:NAME="x",VALUE="bad"',
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n#EXT-X-STREAM-INF:BANDWIDTH=2\n/n/abc/x'
  ]) assert.deepEqual(findHlsChallenge(invalid, masterUrl), { status: 'invalid-playlist' })
  assert.deepEqual(findHlsChallenge('x'.repeat(MAX_PLAYLIST + 1), masterUrl), { status: 'invalid-input' })
  assert.deepEqual(findHlsChallenge(master, 'https://attacker.invalid/api/manifest/hls_playlist/evil'), { status: 'invalid-input' })
  assert.deepEqual(await solveHlsN({ master, masterUrl, playerScript: player, solve: sandboxSolve }), { status: 'solved', unsolved: 'abcdef', solved: 'fedcba' })
  let calls = 0
  const opts = { master, masterUrl, playerScript: player, solve: async () => { calls++; throw Error('https://secret.invalid/token') } }
  assert.deepEqual(await solveHlsN(opts), { status: 'solver-failed' })
  assert.deepEqual(await solveHlsN({ ...opts, playerScript: 'x'.repeat(MAX_PLAYER + 1) }), { status: 'invalid-input' })
  assert.equal(calls, 1)
  for (const solved of ['abcdef', 'a/b', 'x'.repeat(257), '', null]) {
    const result = { type: 'result', responses: [{ type: 'result', data: { abcdef: solved } }] }
    assert.deepEqual(await solveHlsN({ ...opts, solve: () => result }), { status: 'solver-failed' })
  }
  assert.deepEqual(await solveHlsN({ ...opts, solve: () => new Promise(() => {}), timeoutMs: 10 }), { status: 'timeout' })
  const controller = new AbortController()
  let ran = false
  const pending = solveHlsN({ ...opts, solve: () => { ran = true; return new Promise(() => {}) }, signal: controller.signal })
  controller.abort(); assert.deepEqual(await pending, { status: 'cancelled' }); assert.equal(ran, false)
  const controller2 = new AbortController()
  let innerSignal
  const running = solveHlsN({ ...opts, solve: (_input, { signal }) => { innerSignal = signal; return new Promise(() => {}) }, signal: controller2.signal })
  await Promise.resolve(); controller2.abort()
  assert.deepEqual(await running, { status: 'cancelled' }); assert.equal(innerSignal.aborted, true)
  const source = fs.readFileSync('src/main/nativePlaybackRuntime.cjs', 'utf8')
  assert.doesNotMatch(source, /nativeHlsNSolver/, 'the experiment is not wired into normal playback')
  console.log('Offline HLS n challenge validation, EJS synthetic solve, timeout and cancellation passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
