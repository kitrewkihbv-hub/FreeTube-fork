const assert = require('node:assert/strict')
const http = require('node:http')
const { createLoopbackHlsProxy, parseRange, parseContentRange } = require('../src/main/nativeLoopbackHlsProxy.cjs')

const root = 'https://manifest.googlevideo.com/api/manifest/hls_variant/n/abc/master.m3u8'
const requests = []
const files = new Map([
  [root.replace('/n/abc/', '/n/xyz/'), '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=123,AUDIO="audio"\nvideo.m3u8\n'],
  ['https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/video.m3u8', '#EXTM3U\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="3@0"\n#EXTINF:1,\nsegment.mp4\n#EXT-X-ENDLIST\n'],
  ['https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/audio.m3u8', '#EXTM3U\n#EXTINF:1,\naudio.mp4\n#EXT-X-ENDLIST\n'],
  ['https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/init.mp4', 'abcdef'],
  ['https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/segment.mp4', 'ghijkl'],
  ['https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/audio.mp4', 'mnopqr']
])
async function fakeFetch(url, options) {
  requests.push({ url, options })
  const value = files.get(url)
  if (!value) return new Response('', { status: 404 })
  if (options.headers.Range) {
    const range = parseRange(options.headers.Range)
    const end = Math.min(range.end ?? value.length - 1, value.length - 1)
    return new Response(value.slice(range.start, end + 1), { status: 206, headers: { 'content-range': `bytes ${range.start}-${end}/${value.length}`, 'content-length': String(end - range.start + 1), 'content-type': 'video/mp4' } })
  }
  return new Response(value, { status: 200, headers: { 'content-length': String(Buffer.byteLength(value)), 'content-type': 'video/mp4' } })
}
function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }))
      response.on('error', reject)
    }).on('error', reject)
  })
}
const uris = text => [...text.matchAll(/http:\/\/127\.0\.0\.1:[^"\s]+/g)].map(match => match[0])
async function main() {
  assert.throws(() => createLoopbackHlsProxy({ rootUrl: 'https://evil.test/x', fetch: fakeFetch }))
  assert.equal(parseContentRange('bytes 0-3/10', parseRange('bytes=0-8')), null)
  assert.equal(parseContentRange('bytes 0-3/10', parseRange('bytes=0-')), null)
  assert.equal(parseContentRange('bytes 0-3/4', parseRange('bytes=0-8')).length, 4)
  assert.equal(parseContentRange('bytes 0-3/4', parseRange('bytes=0-')).length, 4)
  const proxy = createLoopbackHlsProxy({ rootUrl: root, mapping: { unsolved: 'abc', solved: 'xyz' }, fetch: fakeFetch })
  const address = await proxy.start()
  const master = await get(address)
  assert.equal(master.status, 200)
  assert(!master.body.includes('googlevideo'))
  assert.equal((await get(address)).body, master.body, 'playlist refresh reuses opaque routes')
  const [audioUrl, videoUrl] = uris(master.body)
  const video = await get(videoUrl)
  const [init, segment] = uris(video.body)
  const audio = await get(audioUrl)
  assert.equal((await get(uris(audio.body)[0])).body, 'mnopqr')
  const range = await get(init, { Range: 'bytes=1-3' })
  assert.equal(range.status, 206); assert.equal(range.body, 'bcd'); assert.equal(range.headers['content-range'], 'bytes 1-3/6')
  assert.equal((await get(segment)).body, 'ghijkl')
  assert.equal((await get(segment, { Cookie: 'secret=fake', Authorization: 'Bearer fake' })).body, 'ghijkl')
  assert.equal((await get(init, { Range: 'bytes=0-1,3-4' })).status, 416)
  assert.equal((await get(address, { Origin: 'https://evil.test' })).status, 404)
  assert.equal((await get(address, { Host: 'evil.test' })).status, 404)
  assert.equal((await get(address.replace(/\/v1\/[a-f0-9]{32}\//, '/v1/' + '0'.repeat(32) + '/'))).status, 404)
  assert(requests.every(({ options }) => options.redirect === 'error' && options.credentials === 'omit' && !options.headers.Cookie && !options.headers.Authorization))
  assert(requests.every(({ url }) => !url.includes('/n/abc/')))
  const videoSource = 'https://manifest.googlevideo.com/api/manifest/hls_variant/n/xyz/video.m3u8'
  const bareVod = '#EXTM3U\n#EXT-X-BYTERANGE:3@0\n/len/1500/segment-a.mp4\n/len/2250/segment-b.mp4\n#EXT-X-ENDLIST\n'
  files.set(videoSource, bareVod)
  const normalized = await get(videoUrl)
  assert.equal(normalized.status, 200)
  assert(normalized.body.includes('#EXT-X-TARGETDURATION:3\n'))
  assert(normalized.body.includes('#EXTINF:1.500000,\n#EXT-X-BYTERANGE:3@0\n'))
  assert(normalized.body.includes('#EXTINF:2.250000,\n'))
  assert(!normalized.body.includes('googlevideo'))
  for (const invalid of [
    bareVod.replace('#EXT-X-ENDLIST\n', ''),
    bareVod.replace('/len/1500/', '/len/0/'),
    bareVod.replace('/len/1500/', '/len/600001/'),
    bareVod.replace('/len/1500/', '/len/1500/len/2000/'),
    bareVod.replace('#EXTM3U\n', '#EXTM3U\n#EXT-X-TARGETDURATION:1\n')
  ]) {
    files.set(videoSource, invalid)
    assert.equal((await get(videoUrl)).status, 502, 'unknown or unsafe durations fail closed')
  }
  files.set(root.replace('/n/abc/', '/n/xyz/'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://evil.test/playlist\n')
  assert.equal((await get(address)).status, 502)
  files.set(root.replace('/n/abc/', '/n/xyz/'), '#EXTM3U\n#EXT-X-DEFINE:NAME="x",VALUE="y"\n')
  assert.equal((await get(address)).status, 502)
  proxy.stop()
  await assert.rejects(proxy.start())
  const badRedirect = createLoopbackHlsProxy({ rootUrl: root, fetch: async () => ({ status: 200, redirected: true }) })
  const redirectUrl = await badRedirect.start()
  assert.equal((await get(redirectUrl)).status, 502)
  badRedirect.stop()
  // Exercise redirect:error with an actual local HTTP transport, not only a
  // mocked Response. The only destinations are these synthetic servers.
  let redirectedRequests = 0, initialRequests = 0, forwardedCredentials = 0
  const sentinel = http.createServer((_req, res) => { redirectedRequests++; res.end('unexpected') })
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve))
  const upstream = http.createServer((req, res) => {
    initialRequests++
    if (req.headers.cookie || req.headers.authorization) forwardedCredentials++
    res.writeHead(302, { Location: `http://127.0.0.1:${sentinel.address().port}/unexpected` }); res.end()
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const realRedirect = createLoopbackHlsProxy({ rootUrl: root, fetch: (_url, options) =>
    globalThis.fetch(`http://127.0.0.1:${upstream.address().port}/fixture`, options) })
  try {
    const redirectAddress = await realRedirect.start()
    assert.equal((await get(redirectAddress, { Cookie: 'secret=fake', Authorization: 'Bearer fake' })).status, 502)
    assert.equal(initialRequests, 1)
    assert.equal(redirectedRequests, 0, 'redirect target was not contacted')
    assert.equal(forwardedCredentials, 0, 'local caller credentials are not forwarded')
  } finally { realRedirect.stop(); upstream.close(); sentinel.close() }
  // Repeated refreshes must not consume new route entries; allocation is
  // transactional if a later URI exceeds the cap or is rejected.
  let bigPlaylist = '#EXTM3U\n' + Array.from({ length: 4095 }, (_, i) => `#EXTINF:1,\nsegment-${i}.mp4`).join('\n') + '\n'
  const capped = createLoopbackHlsProxy({ rootUrl: root, fetch: async () => new Response(bigPlaylist) })
  const capUrl = await capped.start()
  const first = await get(capUrl)
  assert.equal(first.status, 200)
  assert.equal((await get(capUrl)).body, first.body)
  bigPlaylist += '#EXTINF:1,\none-more.mp4\n'
  assert.equal((await get(capUrl)).status, 502)
  bigPlaylist = '#EXTM3U\n#EXTINF:1,\nsegment-0.mp4\n'
  assert.equal((await get(capUrl)).status, 200)
  capped.stop()
  let notifyStarted, fetchSignal
  const started = new Promise(resolve => { notifyStarted = resolve })
  const hanging = createLoopbackHlsProxy({ rootUrl: root, fetch: (_url, options) => {
    fetchSignal = options.signal
    notifyStarted()
    return new Promise(() => {}) // deliberately ignores abort
  } })
  const hangingUrl = await hanging.start()
  const pending = get(hangingUrl).catch(() => null)
  await started
  hanging.stop()
  assert.equal(fetchSignal.aborted, true)
  await pending
  let streamPulled, bodyCancelled = false
  const pulled = new Promise(resolve => { streamPulled = resolve })
  const stalled = createLoopbackHlsProxy({ rootUrl: root, fetch: async () => new Response(new ReadableStream({
    pull() { streamPulled(); return new Promise(() => {}) },
    cancel() { bodyCancelled = true }
  }, { highWaterMark: 0 })) })
  const stalledUrl = await stalled.start()
  const stalledRequest = get(stalledUrl).catch(() => null)
  await pulled
  stalled.stop()
  await stalledRequest
  assert.equal(bodyCancelled, true, 'stalled playlist body is cancelled on shutdown')
  console.log('native loopback HLS proxy tests passed')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
