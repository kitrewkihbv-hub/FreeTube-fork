// Unshipped single-session HLS proxy experiment. Unlike the custom AVAsset
// resource loader, this serves media through an opaque loopback capability so
// the main process can reject cross-host redirects without exposing signed URLs
// to the renderer. No cookies or bearer credentials are forwarded. Live use
// requires further security review and integration; fixture tests only.
// Missing-EXTINF handling is inspired by SmartTubeIOS (GPL-3.0, revision
// 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce), but intentionally fails closed
// when durations or an explicit VOD end marker are unavailable.
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { isTrustedHlsUrl } = require('./nativeIosHlsResolver.cjs')

const MAX_PLAYLIST = 1024 * 1024
const MAX_MEDIA = 32 * 1024 * 1024
const MAX_ROUTES = 4096
const MAX_ACTIVE = 16
const TIMEOUT_MS = 20000
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const SAFE_N = /^[A-Za-z0-9_-]{1,256}$/
const opaque = () => randomBytes(16).toString('hex')

function validTarget(value, base) {
  try {
    const url = new URL(value, base)
    if (url.href.length > 16000 || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !(url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com'))) return null
    return url
  } catch { return null }
}
function mapN(url, mapping) {
  const result = new URL(url.href)
  if (mapping) {
    const segments = result.pathname.split('/')
    for (let i = 0; i + 2 < segments.length; i++) {
      if (segments[i] === 'n' && segments[i + 1] === mapping.unsolved) segments[i + 1] = mapping.solved
    }
    result.pathname = segments.join('/')
  }
  return result
}
function parseRange(value) {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > 80) return false
  const match = /^bytes=(\d+)-(\d*)$/.exec(value)
  if (!match) return false
  const start = Number(match[1]), end = match[2] ? Number(match[2]) : null
  if (!Number.isSafeInteger(start) || start > 1_000_000_000_000 ||
      (end !== null && (!Number.isSafeInteger(end) || end < start || end > 1_000_000_000_000))) return false
  return { start, end, header: `bytes=${start}-${end ?? ''}` }
}
function parseContentRange(value, range) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value || '')
  if (!match) return null
  const [start, end, total] = match.slice(1).map(Number)
  if (![start, end, total].every(Number.isSafeInteger) || start !== range.start || end < start || total <= end ||
      (range.end === null ? end !== total - 1 : (end > range.end || (end < range.end && end !== total - 1))) || end - start + 1 > MAX_MEDIA) return null
  return { start, end, total, length: end - start + 1 }
}
async function readText(response, limit, signal) {
  const reader = response.body?.getReader()
  if (!reader) throw Error('invalid response')
  const chunks = []
  let length = 0
  const cancel = () => { try { reader.cancel().catch(() => {}) } catch { /* best effort */ } }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      if (signal.aborted) throw Error('cancelled')
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) throw Error('too large')
      chunks.push(value)
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

function createLoopbackHlsProxy({ rootUrl, mapping = null, fetch: request }) {
  if (!isTrustedHlsUrl(rootUrl) || typeof request !== 'function' || (mapping &&
      (!SAFE_N.test(mapping.unsolved || '') || !SAFE_N.test(mapping.solved || '') || mapping.unsolved === mapping.solved))) {
    throw Error('Invalid HLS proxy input')
  }
  // Copy caller state so a later mutation cannot alter a registered route.
  mapping = mapping ? { unsolved: mapping.unsolved, solved: mapping.solved } : null
  const token = opaque(), routes = new Map(), routeIds = new Map(), controllers = new Set()
  let server, port, started = false, stopped = false, active = 0
  const urlFor = (id, kind) => `http://127.0.0.1:${port}/v1/${token}/${id}/${kind === 'playlist' ? 'index.m3u8' : 'resource.mp4'}`
  function addRoute(target, kind, staged) {
    const url = validTarget(target)
    if (!url) throw Error('invalid resource')
    const mapped = mapN(url, mapping).href
    const key = `${kind}\0${mapped}`
    const existing = routeIds.get(key) || staged.get(key)?.id
    if (existing) return urlFor(existing, kind)
    if (routes.size + staged.size >= MAX_ROUTES) throw Error('too many resources')
    const id = opaque()
    staged.set(key, { id, resource: { url: mapped, kind } })
    return urlFor(id, kind)
  }
  function commitRoutes(staged) {
    for (const [key, { id, resource }] of staged) { routeIds.set(key, id); routes.set(id, resource) }
  }
  function normalizeVodDurations(lines, base) {
    const trimmed = lines.map(line => line.trim())
    const master = trimmed.some(line => /^#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF|MEDIA):/.test(line))
    const hasDurations = trimmed.some(line => line.startsWith('#EXTINF:'))
    if (master || hasDurations || !trimmed.some(line => line && !line.startsWith('#'))) return lines
    // Do not infer an end for a live/event playlist or guess segment lengths.
    if (!trimmed.includes('#EXT-X-ENDLIST')) throw Error('unsupported playlist')
    let maxMs = 0
    const output = []
    for (let i = 0; i < lines.length; i++) {
      const line = trimmed[i]
      if (line && !line.startsWith('#')) {
        const url = validTarget(line, base)
        const matches = url ? [...url.pathname.matchAll(/(?:^|\/)len\/(\d{1,9})(?=\/)/g)] : []
        const ms = matches.length === 1 ? Number(matches[0][1]) : 0
        if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 600000) throw Error('unsupported duration')
        maxMs = Math.max(maxMs, ms)
        // Keep a segment's byte-range tag after the synthesized EXTINF.
        const duration = `#EXTINF:${(ms / 1000).toFixed(6)},`
        const previous = output[output.length - 1]?.trim()
        if (previous?.startsWith('#EXT-X-BYTERANGE:')) output.splice(output.length - 1, 0, duration)
        else output.push(duration)
      }
      output.push(lines[i])
    }
    const targets = trimmed.filter(line => line.startsWith('#EXT-X-TARGETDURATION:'))
    if (targets.length > 1) throw Error('invalid duration')
    const target = targets.length ? /^#EXT-X-TARGETDURATION:(\d{1,6})$/.exec(targets[0]) : null
    if (targets.length && (!target || Number(target[1]) < Math.ceil(maxMs / 1000))) throw Error('invalid duration')
    if (!targets.length) output.splice(1, 0, `#EXT-X-TARGETDURATION:${Math.ceil(maxMs / 1000)}`)
    return output
  }
  function rewrite(master, base) {
    if (typeof master !== 'string' || Buffer.byteLength(master, 'utf8') > MAX_PLAYLIST) throw Error('invalid playlist')
    let lines = master.split(/\r?\n/)
    if (lines[0]?.trim() !== '#EXTM3U' || lines.length > 20000) throw Error('invalid playlist')
    lines = normalizeVodDurations(lines, base)
    const staged = new Map()
    let variantNext = false
    const output = lines.map(raw => {
      const line = raw.trim()
      if (!line) return raw
      if (line.startsWith('#EXT-X-DEFINE:')) throw Error('unsupported playlist')
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        if (variantNext) throw Error('invalid playlist')
        variantNext = true
        return raw
      }
      if (!line.startsWith('#')) {
        const target = validTarget(line, base)
        if (!target) throw Error('invalid resource')
        const kind = variantNext ? 'playlist' : 'media'
        variantNext = false
        return addRoute(target.href, kind, staged)
      }
      if (/URI\s*=/i.test(line)) {
        const matches = [...line.matchAll(/(?:^|[:,])URI="([^"]+)"/g)]
        if (matches.length !== 1 || (line.match(/URI\s*=/gi) || []).length !== 1) throw Error('invalid URI attribute')
        const target = validTarget(matches[0][1], base)
        if (!target) throw Error('invalid resource')
        const kind = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT):/.test(line) ? 'playlist' : 'media'
        const replacement = addRoute(target.href, kind, staged)
        const at = matches[0].index + matches[0][0].indexOf('"') + 1
        return line.slice(0, at) + replacement + line.slice(at + matches[0][1].length)
      }
      return raw
    })
    if (variantNext || stopped) throw Error('invalid playlist')
    commitRoutes(staged)
    return output.join('\n')
  }
  async function serve(req, res) {
    const host = `127.0.0.1:${port}`
    const match = /^\/v1\/([a-f0-9]{32})\/([a-f0-9]{32})\/(index\.m3u8|resource\.mp4)$/.exec(req.url || '')
    if (stopped || req.headers.host !== host || req.headers.origin || req.method !== 'GET' || !match || match[1] !== token) { res.writeHead(404); res.end(); return }
    const resource = routes.get(match[2])
    if (!resource || (resource.kind === 'playlist' ? 'index.m3u8' : 'resource.mp4') !== match[3]) { res.writeHead(404); res.end(); return }
    const range = parseRange(req.headers.range)
    if (range === false || (range && resource.kind === 'playlist')) { res.writeHead(416); res.end(); return }
    if (active >= MAX_ACTIVE) { res.writeHead(503); res.end(); return }
    active++
    const controller = new AbortController()
    controllers.add(controller)
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const interrupted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }))
    const onClose = () => { if (!res.writableFinished) controller.abort() }
    res.on('close', onClose)
    try {
      const headers = { 'User-Agent': UA, Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/' }
      if (range) headers.Range = range.header
      const response = await Promise.race([request(resource.url, { method: 'GET', headers, credentials: 'omit', redirect: 'error', signal: controller.signal }), interrupted])
      if (controller.signal.aborted || stopped || !response || response.redirected ||
          (response.url && response.url !== resource.url) || response.status !== (range ? 206 : 200)) throw Error('fetch failed')
      const lengthHeader = response.headers?.get('content-length')
      if (lengthHeader && (!/^\d+$/.test(lengthHeader) || Number(lengthHeader) > (resource.kind === 'playlist' ? MAX_PLAYLIST : MAX_MEDIA))) throw Error('too large')
      if (resource.kind === 'playlist') {
        const text = await Promise.race([readText(response, MAX_PLAYLIST, controller.signal), interrupted])
        const rewritten = rewrite(text, resource.url)
        if (controller.signal.aborted || stopped) throw Error('cancelled')
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(rewritten), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        res.end(rewritten)
      } else {
        const contentRange = range ? parseContentRange(response.headers?.get('content-range'), range) : null
        if (range && (!contentRange || (lengthHeader && Number(lengthHeader) !== contentRange.length))) throw Error('invalid range')
        if (!response.body) throw Error('invalid response')
        const mime = response.headers?.get('content-type')?.split(';')[0].trim().toLowerCase()
        const contentType = ['video/mp4', 'audio/mp4', 'video/mp2t'].includes(mime) ? mime : 'application/octet-stream'
        const headers = { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
        if (lengthHeader) headers['Content-Length'] = lengthHeader
        if (contentRange) { headers['Content-Range'] = `bytes ${contentRange.start}-${contentRange.end}/${contentRange.total}`; headers['Content-Length'] = String(contentRange.length) }
        let count = 0
        const limit = new Transform({ transform(chunk, _encoding, callback) {
          count += chunk.length
          if (count > MAX_MEDIA || (contentRange && count > contentRange.length)) callback(Error('too large'))
          else callback(null, chunk)
        }, flush(callback) { callback((contentRange && count !== contentRange.length) || (lengthHeader && count !== Number(lengthHeader)) ? Error('invalid length') : null) } })
        res.writeHead(range ? 206 : 200, headers)
        await pipeline(Readable.fromWeb(response.body), limit, res, { signal: controller.signal })
      }
    } catch {
      if (!res.headersSent && !res.destroyed) { res.writeHead(502, { 'Cache-Control': 'no-store' }); res.end() } else if (!res.destroyed) res.destroy()
    } finally {
      clearTimeout(timer); res.removeListener('close', onClose); controllers.delete(controller); controller.abort(); active--
    }
  }
  async function start() {
    if (started || stopped) throw Error('HLS proxy unavailable')
    started = true
    server = http.createServer((req, res) => { serve(req, res).catch(() => { if (!res.destroyed) res.destroy() }) })
    // Bound idle loopback clients separately from in-flight upstream work.
    // A local process can still deny service; this is not an OS-level sandbox.
    server.maxConnections = 32
    server.maxHeadersCount = 32
    server.keepAliveTimeout = 1000
    server.headersTimeout = 10000
    server.requestTimeout = 20000
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    if (stopped) { server.close(); throw Error('HLS proxy unavailable') }
    port = server.address().port
    const staged = new Map()
    const root = addRoute(rootUrl, 'playlist', staged)
    commitRoutes(staged)
    return root
  }
  function stop() {
    if (stopped) return
    stopped = true
    for (const controller of controllers) controller.abort()
    controllers.clear(); routes.clear(); routeIds.clear()
    server?.close()
    server?.closeAllConnections?.()
  }
  return { start, stop }
}
module.exports = { createLoopbackHlsProxy, parseRange, parseContentRange }
