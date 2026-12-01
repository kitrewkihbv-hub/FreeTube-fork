// Unshipped anonymous HLS transport experiment. This is not connected to the
// app or a security-reviewed network sandbox. It does not use Electron's
// cookie jar, proxy settings, account credentials, redirects, or retries.
// DNS and HTTPS are injectable ONLY by trusted main-process fixture tests.
const dns = require('node:dns').promises
const https = require('node:https')
const { isIP } = require('node:net')
const { Readable } = require('node:stream')

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const YOUTUBE_ORIGIN = 'https://www.youtube.com'
const MAX_URL = 16000
const MAX_RANGE = 1_000_000_000_000
function failure(code) { const e = new Error('Anonymous HLS transport unavailable'); e.code = code; return e }

// Deliberately IPv4-only until IPv6 global-address classification is reviewed.
// This rejects private, loopback, documentation, multicast, reserved and other
// special-purpose blocks; it is not a substitute for network-level isolation.
function isPublicV4(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return false
  const [a, b, c] = address.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false
  if (a === 203 && b === 0 && c === 113) return false
  return true
}
function allowedUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return null
  try {
    const url = new URL(value)
    if (url.href.length > MAX_URL || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null
    if (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com')) return { url, kind: 'media' }
    if (url.hostname === 'www.youtube.com' && !url.search &&
        /^\/s\/player\/[a-f0-9]{8,16}\/player_es6[.]vflset\/en_US\/base[.]js$/.test(url.pathname)) return { url, kind: 'player' }
    return null
  } catch { return null }
}
function safeRange(value) {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > 80) return false
  const match = /^bytes=(\d+)-(\d*)$/.exec(value)
  if (!match) return false
  const start = Number(match[1]), end = match[2] ? Number(match[2]) : null
  if (!Number.isSafeInteger(start) || start > MAX_RANGE || (end !== null && (!Number.isSafeInteger(end) || end < start || end > MAX_RANGE))) return false
  return `bytes=${start}-${end ?? ''}`
}
function requestHeaders(kind, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('invalid-input')
  let range = null
  for (const [key, value] of Object.entries(input)) {
    const name = key.toLowerCase()
    if (!['user-agent', 'origin', 'referer', 'range'].includes(name)) throw failure('invalid-input')
    if (name === 'range') {
      if (range !== null) throw failure('invalid-input')
      range = safeRange(value)
      if (range === false || kind !== 'media') throw failure('invalid-input')
    }
  }
  const headers = { 'User-Agent': USER_AGENT }
  if (kind === 'media') { headers.Origin = YOUTUBE_ORIGIN; headers.Referer = `${YOUTUBE_ORIGIN}/` }
  if (range) headers.Range = range
  return headers
}

function createAnonymousHlsTransport({ lookup = host => dns.lookup(host, { family: 4, all: true }), request = https.request, timeoutMs = 20000 } = {}) {
  if (typeof lookup !== 'function' || typeof request !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw failure('invalid-input')
  return function fetchAnonymous(value, options = {}) {
    const target = allowedUrl(value)
    if (!target || options.method !== 'GET' || options.credentials !== 'omit' || options.redirect !== 'error') return Promise.reject(failure('invalid-input'))
    let headers
    try { headers = requestHeaders(target.kind, options.headers) } catch { return Promise.reject(failure('invalid-input')) }
    const signal = options.signal
    if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) return Promise.reject(failure('invalid-input'))
    if (signal?.aborted) return Promise.reject(failure('cancelled'))
    return new Promise((resolve, reject) => {
      let req, response, settled = false, closed = false
      const cleanup = () => {
        if (closed) return
        closed = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort)
      }
      const interrupt = code => {
        if (closed) return
        if (!settled) { settled = true; reject(failure(code)) }
        try { req?.destroy(failure(code)) } catch { /* best effort */ }
        try { response?.destroy(failure(code)) } catch { /* best effort */ }
        cleanup()
      }
      const onAbort = () => interrupt('cancelled')
      const timer = setTimeout(() => interrupt('timeout'), timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      Promise.resolve().then(() => lookup(target.url.hostname)).then(records => {
        if (closed || signal?.aborted) return
        const address = Array.isArray(records) && records.length <= 256 ? records.find(item => item?.family === 4 && isPublicV4(item.address))?.address : null
        if (!address) { interrupt('dns-failed'); return }
        // Pin the selected validated address for this request. TLS still verifies
        // the original hostname; no follow-up request is made on redirects.
        req = request(target.url, { method: 'GET', headers, agent: false, family: 4, autoSelectFamily: false, maxHeaderSize: 16384,
          lookup: (host, _options, callback) => {
            if (host !== target.url.hostname) callback(failure('dns-failed'))
            else callback(null, address, 4)
          } }, incoming => {
          response = incoming
          incoming.once('error', () => { if (!settled) interrupt('network-failed'); else cleanup() })
          if (closed || signal?.aborted) { try { incoming.destroy() } catch {}; return }
          const status = incoming.statusCode
          if (!Number.isInteger(status) || status < 200 || status >= 600 || (status >= 300 && status < 400)) {
            incoming.resume(); interrupt('network-failed'); return
          }
          incoming.once('end', cleanup); incoming.once('close', cleanup)
          const responseHeaders = { get(name) {
            const key = String(name).toLowerCase()
            if (!['content-type', 'content-length', 'content-range'].includes(key)) return null
            const item = incoming.headers?.[key]
            return Array.isArray(item) ? item.join(', ') : (typeof item === 'string' ? item : null)
          } }
          try {
            const body = Readable.toWeb(incoming)
            settled = true
            resolve({ ok: status >= 200 && status < 300, status, redirected: false, url: target.url.href, headers: responseHeaders, body })
          } catch { interrupt('network-failed') }
        })
        req.once('error', () => interrupt('network-failed'))
        req.end()
      }, () => interrupt('dns-failed')).catch(() => interrupt('network-failed'))
    })
  }
}
module.exports = { createAnonymousHlsTransport, isPublicV4, allowedUrl, safeRange }
