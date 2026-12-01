// Unshipped local wrapper for one anonymous YouTube embed. It only serves an
// inert HTML document over a random loopback capability; it never fetches
// YouTube, receives cookies or contacts the user's account. A caller must
// supply a separately reviewed WKWebView navigation/network policy and own the
// wrapper lifecycle. This is not wired into the app.
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { createAnonymousEmbedDocument } = require('./nativeYoutubeEmbedExperiment.cjs')

function createEmbedWrapper(videoId, { autoplay = false } = {}) {
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || typeof autoplay !== 'boolean') throw new TypeError('Invalid embed input')
  const capability = randomBytes(16).toString('hex')
  const path = `/v1/${capability}/index.html`
  const sockets = new Set()
  let server = null, started = false, stopped = false, port = 0, html = null, cancelStart = null
  function reject(res) {
    res.writeHead(404, { 'Cache-Control': 'no-store', 'Content-Length': '0', 'X-Content-Type-Options': 'nosniff' }); res.end()
  }
  function stop() {
    if (stopped) return
    stopped = true
    html = null
    if (cancelStart) { const cancel = cancelStart; cancelStart = null; cancel() }
    for (const socket of sockets) socket.destroy()
    try { server?.close() } catch { /* also close once a pending listen completes */ }
  }
  async function start() {
    if (started || stopped) throw Error('Embed wrapper unavailable')
    started = true
    server = http.createServer((req, res) => {
      if (stopped || !html || req.method !== 'GET' || req.url !== path || req.headers.host !== `127.0.0.1:${port}` || req.headers.origin) { reject(res); return }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html),
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' })
      res.end(html)
    })
    server.maxConnections = 16
    server.maxHeadersCount = 32
    server.headersTimeout = 10000
    server.requestTimeout = 20000
    server.keepAliveTimeout = 1000
    server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
    server.on('error', () => stop())
    try {
      await new Promise((resolve, reject) => {
        cancelStart = () => reject(Error('Embed wrapper unavailable'))
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          cancelStart = null
          if (stopped) { server.close(); reject(Error('Embed wrapper unavailable')); return }
          resolve()
        })
      })
    } catch { stop(); throw Error('Embed wrapper unavailable') }
    if (stopped) { server.close(); throw Error('Embed wrapper unavailable') }
    const address = server.address()
    if (!address || typeof address === 'string' || !Number.isInteger(address.port)) { stop(); throw Error('Embed wrapper unavailable') }
    port = address.port
    try { html = createAnonymousEmbedDocument(videoId, { wrapperPort: port, autoplay }).html } catch { stop(); throw Error('Embed wrapper unavailable') }
    return `http://127.0.0.1:${port}${path}`
  }
  return { start, stop }
}
module.exports = { createEmbedWrapper }
