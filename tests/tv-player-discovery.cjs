// No network, account cookies, real player scripts or Electron are used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createTvPlayerDiscovery } = require('../src/main/tvPlayerDiscovery.cjs')
const { SMART_TV_DOWNGRADED_USER_AGENT } = require('../src/main/smartTvIdentity.cjs')
const calls = []
let content = JSON.stringify({ player_url: '/s/player/id/tv-player-ias.vflset/tv-player-ias.js' })
let concurrent = 0, maxConcurrent = 0
const session = {
  async setProxy(proxy) { calls.push({ proxy }) },
  async fetch(url, init) {
    concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent)
    calls.push({ url, init })
    await new Promise(resolve => setTimeout(resolve, 5))
    concurrent--
    return new Response(content)
  }
}
;(async () => {
  const discover = createTvPlayerDiscovery(() => session)
  const [a, b] = await Promise.all([discover('http://proxy.example:8080'), discover()])
  assert.equal(a, 'https://www.youtube.com/s/player/id/tv-player-ias.vflset/tv-player-ias.js')
  assert.equal(b, a); assert.equal(maxConcurrent, 1)
  assert.deepEqual(calls[0].proxy, { proxyRules: 'http://proxy.example:8080' })
  assert.deepEqual(calls[2].proxy, { mode: 'system' })
  for (const { url, init } of calls.filter(call => call.url)) {
    assert.equal(url, 'https://www.youtube.com/tv')
    assert.equal(init.credentials, 'omit'); assert.equal(init.redirect, 'error')
    assert.equal(init.headers['User-Agent'], SMART_TV_DOWNGRADED_USER_AGENT)
    assert.equal(init.headers.Cookie, undefined); assert.equal(init.headers.Authorization, undefined)
  }
  content = JSON.stringify({ player_url: 'https://attacker.invalid/s/player/id/tv-player-ias.vflset/tv-player-ias.js?secret' })
  await assert.rejects(discover(), error => error.message === 'TV player discovery unavailable')
  content = 'x'.repeat(5_000_001)
  await assert.rejects(discover(), /unavailable/)
  content = JSON.stringify({ player_url: '/s/player/id/tv-player-ias.vflset/tv-player-ias.js' })
  assert.equal(await discover(), a, 'a rejection does not poison the queue')
  for (const stuck of ['proxy', 'fetch']) {
    let fetches = 0, signal
    const slow = createTvPlayerDiscovery(() => ({
      setProxy: () => stuck === 'proxy' ? new Promise(() => {}) : Promise.resolve(),
      fetch: (_url, init) => { fetches++; signal = init.signal; return new Promise(() => {}) }
    }), { proxyTimeoutMs: 5, requestTimeoutMs: 5 })
    const first = slow(), second = slow()
    await assert.rejects(first, /unavailable/); await assert.rejects(second, /unavailable/)
    assert.equal(fetches, stuck === 'proxy' ? 0 : 1, 'a timed-out session is never reused')
    if (signal) assert.equal(signal.aborted, true)
  }
  const index = fs.readFileSync('src/main/index.js', 'utf8')
  const preload = fs.readFileSync('src/preload/interface.js', 'utf8')
  assert.match(index, /ipcMain\.handle\(IpcChannels\.DISCOVER_DOWNGRADED_TV_PLAYER,\s*\(event\)\s*=>\s*\{\s*if \(isFreeTubeUrl\(event\.senderFrame\.url\)\) return discoverTvPlayer\(proxyUrl\)/)
  assert.match(preload, /discoverDowngradedTvPlayer: \(\) => ipcRenderer\.invoke\(IpcChannels\.DISCOVER_DOWNGRADED_TV_PLAYER\)/)
  console.log('Anonymous bounded TV player discovery and IPC tests passed (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
