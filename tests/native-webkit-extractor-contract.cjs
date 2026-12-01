// Pure-JS tests of the partial, offline-only WKWebView interceptor.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const header = fs.readFileSync('src/native/webkit-hls-interceptor.h', 'utf8')
const source = header.match(/R"MACTUBE_JS\(([\s\S]*?)\)MACTUBE_JS";/)?.[1]
assert.ok(source)
const id = 'abcdefghijk', other = 'lmnopqrstuv'
const manifest = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic?secret=fake'
const payload = (videoId = id, url = manifest) => ({ videoDetails: { videoId }, streamingData: { hlsManifestUrl: url } })
function makeContext(schedule = callback => queueMicrotask(callback), suppliedFetch = null) {
  const messages = []
  const location = { href: `https://www.youtube.com/watch?v=${id}`, hostname: 'www.youtube.com', origin: 'https://www.youtube.com' }
  let responseBody = JSON.stringify(payload())
  let fetchFinish
  let hold = false
  class XHR {
    open() {}
    send() {}
    addEventListener(event, callback) { if (event === 'load') this.onLoad = callback }
    fire(value, responseType = '') {
      this.responseType = responseType
      if (responseType === 'json') this.response = value
      else this.responseText = value
      this.onLoad?.call(this)
    }
  }
  const handlers = {}
  let scripts = []
  const window = {
    webkit: { messageHandlers: { mactubeHls: { postMessage: value => messages.push(value) } } },
    fetch: suppliedFetch || (() => hold ? new Promise(resolve => { fetchFinish = resolve }) : Promise.resolve(new Response(responseBody)))
  }
  const document = { addEventListener: (event, callback) => { handlers[event] = callback }, querySelectorAll: () => scripts }
  const context = { location, window, document, XMLHttpRequest: XHR, URL, TextDecoder, Response, setTimeout: schedule }
  vm.runInNewContext(source, context)
  return { window, location, handlers, XHR, messages, setScripts: values => { scripts = values.map(src => ({ src })) }, setResponse: value => { responseBody = value }, hold: () => { hold = true }, finish: () => fetchFinish(new Response(responseBody)) }
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10))
async function test() {
  {
    const f = makeContext()
    await f.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0].videoId, id); assert.equal(f.messages[0].manifestUrl, manifest)
    assert.equal(f.messages[0].playerId, null)
  }
  {
    const f = makeContext(); f.window.ytcfg = { get: () => 'https://www.youtube.com/s/player/deadbeef/player_es6/base.js' }
    await f.window.fetch('/youtubei/v1/player'); await settle(); assert.equal(f.messages[0].playerId, 'deadbeef')
    const g = makeContext(); g.window.ytcfg = { get: () => 'https://www.youtube.com.evil.invalid/s/player/deadbeef/base.js' }
    await g.window.fetch('/youtubei/v1/player'); await settle(); assert.equal(g.messages[0].playerId, null)
  }
  {
    const f = makeContext(); let attempts = 0
    f.window.ytcfg = { get: () => ++attempts >= 5 ? '/s/player/deadbeef/player_es6/base.js' : null }
    await f.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0].playerId, 'deadbeef', 'late player ID is captured')
    const g = makeContext()
    g.window.ytcfg = { get: () => { throw Error('unavailable') } }
    g.setScripts(['https://[bad', 'https://www.youtube.com/s/player/deadbeef/player_es6/base.js'])
    await g.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(g.messages[0].playerId, 'deadbeef', 'invalid candidates do not hide a later valid script')
  }
  {
    const f = makeContext()
    const x = new f.XHR(); x.open('POST', '/youtubei/v1/player'); x.send(); x.fire(JSON.stringify(payload()))
    await settle(); assert.equal(f.messages.length, 1)
  }
  {
    const f = makeContext()
    const x = new f.XHR(); x.open('POST', '/youtubei/v1/player'); x.send(); x.fire(payload(), 'json')
    await settle(); assert.equal(f.messages.length, 1)
  }
  {
    const f = makeContext(); f.window.ytInitialPlayerResponse = payload(); f.handlers.DOMContentLoaded()
    await settle(); assert.equal(f.messages.length, 1)
  }
  for (const url of ['https://www.youtube.com.evil.invalid/youtubei/v1/player', 'https://www.youtube.com:444/youtubei/v1/player', '/youtubei/v1/player/extra']) {
    const f = makeContext(); await f.window.fetch(url); await settle(); assert.equal(f.messages.length, 0)
  }
  for (const value of [
    payload(other), payload(id, 'https://manifest.googlevideo.com.evil.invalid/api/manifest/hls_playlist/x'),
    payload(id, 'http://manifest.googlevideo.com/api/manifest/hls_playlist/x'), payload(id, 'https://u@manifest.googlevideo.com/api/manifest/hls_playlist/x'),
    payload(id, 'https://manifest.googlevideo.com/api/manifest/hls_playlist/x#fragment')
  ]) {
    const f = makeContext(); f.setResponse(JSON.stringify(value)); await f.window.fetch('/youtubei/v1/player'); await settle(); assert.equal(f.messages.length, 0)
  }
  {
    const f = makeContext(); f.setResponse('x'.repeat(2 * 1024 * 1024 + 1)); await f.window.fetch('/youtubei/v1/player'); await settle(); assert.equal(f.messages.length, 0)
  }
  {
    let clones = 0, cancellations = 0
    const pending = []
    const response = { clone() {
      clones++
      return { body: { getReader: () => ({
        read: () => new Promise(resolve => pending.push(resolve)),
        cancel: () => { cancellations++; return Promise.resolve() }
      }) } }
    } }
    const f = makeContext(undefined, () => Promise.resolve(response))
    await Promise.all(Array.from({ length: 8 }, () => f.window.fetch('/youtubei/v1/player')))
    await settle()
    assert.equal(clones, 4, 'only four stalled cloned responses are retained')
    pending.shift()({ done: true }); await settle()
    assert.equal(cancellations, 1, 'a finished reader is cancelled')
    await f.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(clones, 5, 'a finished reader frees capacity')
    for (const finish of pending) finish({ done: true })
    await settle(); assert.equal(cancellations, 5)
    assert.equal(f.messages.length, 0)
  }
  {
    const f = makeContext(); f.hold(); const pending = f.window.fetch('/youtubei/v1/player')
    f.location.href = `https://www.youtube.com/watch?v=${other}`; f.finish(); await pending; await settle(); assert.equal(f.messages.length, 0, 'stale page response rejected')
  }
  {
    const timers = [], f = makeContext(callback => timers.push(callback))
    await f.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(timers.length, 1); assert.equal(f.messages.length, 0)
    f.location.href = `https://www.youtube.com/watch?v=${other}`
    f.setResponse(JSON.stringify(payload(other)))
    await f.window.fetch('/youtubei/v1/player'); await settle()
    assert.equal(timers.length, 2)
    f.window.ytcfg = { get: () => '/s/player/deadbeef/base.js' }
    timers.shift()(); timers.shift()()
    assert.equal(f.messages.length, 1); assert.equal(f.messages[0].videoId, other)
    assert.equal(f.messages[0].playerId, 'deadbeef', 'stale retry cannot override new page')
  }
  const native = fs.readFileSync('src/native/mactube-webkit-probe.mm', 'utf8')
  assert.match(native, /#if !defined\(MACTUBE_WEBKIT_TEST\)/)
  assert.match(native, /nonPersistentDataStore/)
  assert.match(native, /message\.frameInfo\.isMainFrame/)
  assert.doesNotMatch(fs.readFileSync('_scripts/build-native-mac-player.cjs', 'utf8'), /mactube-webkit-probe/)
  console.log('Partial WebKit interception, stale-response checks and offline-only isolation passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
