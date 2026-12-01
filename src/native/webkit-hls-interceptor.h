// Experimental partial WebKit player-response interceptor, inspired by the
// SmartTubeIOS extractor (GPL-3.0, revision 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce).
// Does not implement its n-solver, token capture, proxy, account or fallbacks.
// Injected only into the main frame, at document start. Native code must still
// independently validate the frame, video and URL; the page is not trusted.
static const char kWebKitHlsInterceptor[] = R"MACTUBE_JS(
(() => {
  'use strict'
  const maxBytes = 2 * 1024 * 1024
  let sent = false
  let pending = false
  let pendingId = null
  let candidateGeneration = 0
  const pageId = () => {
    try { return new URL(location.href).searchParams.get('v') } catch { return null }
  }
  const isPlayer = input => {
    try {
      const value = typeof input === 'string' ? input : input && (input.url || input.href)
      const url = new URL(value, location.href)
      const youtube = url.protocol === 'https:' &&
        (url.hostname === 'www.youtube.com' || url.hostname === 'youtubei.googleapis.com') && !url.port
      // Only reachable in the test-only addon, which itself restricts navigation
      // to an explicitly selected loopback fixture. Production uses HTTPS above.
      const local = location.hostname === '127.0.0.1' && url.origin === location.origin
      return (youtube || local) && url.pathname === '/youtubei/v1/player'
    } catch { return false }
  }
  const trustedHls = value => {
    try {
      if (typeof value !== 'string' || value.length > 16000) return false
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
        (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com')) &&
        /^\/api\/manifest\/hls_(playlist|variant)\//.test(url.pathname)
    } catch { return false }
  }
  const playerId = () => {
    try {
      const candidates = []
      if (window.ytcfg && typeof window.ytcfg.get === 'function') {
        try { candidates.push(window.ytcfg.get('PLAYER_JS_URL')) } catch { /* try other sources */ }
        try { candidates.push(window.ytcfg.get('jsUrl')) } catch { /* try other sources */ }
      }
      const scripts = document.querySelectorAll('script[src]')
      for (let i = 0; i < Math.min(scripts.length, 128); i++) candidates.push(scripts[i].src)
      for (const candidate of candidates) {
        if (typeof candidate !== 'string' || !candidate) continue
        try {
          const url = new URL(candidate, 'https://www.youtube.com/')
          if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.port || url.username || url.password) continue
          const match = url.pathname.match(/^\/s\/player\/([a-f0-9]{8,16})\//)
          if (match) return match[1]
        } catch { /* malformed candidate; continue */ }
      }
    } catch { /* player version not yet available */ }
    return null
  }
  // The player response can arrive before ytcfg or script tags. Wait briefly
  // for the player ID, but never use a candidate after page/video navigation.
  const sendWhenReady = (url, requestedId, attempt, generation) => {
    if (generation !== candidateGeneration) return
    try {
      if (sent || pageId() !== requestedId) { pending = false; pendingId = null; return }
      const id = playerId()
      if (!id && attempt < 10) {
        setTimeout(() => sendWhenReady(url, requestedId, attempt + 1, generation), 100)
        return
      }
      sent = true
      pending = false
      pendingId = null
      window.webkit.messageHandlers.mactubeHls.postMessage({ videoId: requestedId, manifestUrl: url, playerId: id })
    } catch { pending = false; pendingId = null }
  }
  const inspect = (value, requestedId) => {
    try {
      if (sent || !requestedId || pageId() !== requestedId) return
      if (pending && pendingId !== requestedId) { pending = false; pendingId = null; candidateGeneration++ }
      if (pending) return
      const data = typeof value === 'string' ? JSON.parse(value) : value
      const url = data && data.streamingData && data.streamingData.hlsManifestUrl
      if (!data || !data.videoDetails || data.videoDetails.videoId !== requestedId || !trustedHls(url)) return
      pending = true
      pendingId = requestedId
      sendWhenReady(url, requestedId, 0, ++candidateGeneration)
    } catch { pending = false; pendingId = null /* malformed or unavailable response */ }
  }
  const originalOpen = XMLHttpRequest.prototype.open
  const originalSend = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mactubePlayer = isPlayer(url)
    this.__mactubeVideo = this.__mactubePlayer ? pageId() : null
    return originalOpen.apply(this, arguments)
  }
  XMLHttpRequest.prototype.send = function () {
    if (this.__mactubePlayer) {
      const requestedId = this.__mactubeVideo
      this.addEventListener('load', function () {
        try {
          if (this.responseType === 'json') inspect(this.response, requestedId)
          else if ((!this.responseType || this.responseType === 'text') && this.responseText.length <= maxBytes) inspect(this.responseText, requestedId)
        } catch { /* cross-origin or incompatible response type */ }
      })
    }
    return originalSend.apply(this, arguments)
  }
  const originalFetch = window.fetch
  // Cloning a response tees its stream; bound simultaneous readers so a page
  // cannot make the interceptor retain arbitrarily many response bodies. The
  // outer extraction timeout still tears down permanently stalled readers.
  const maxReaders = 4
  let activeReaders = 0
  if (typeof originalFetch === 'function') {
    window.fetch = function (input) {
      const requestedId = isPlayer(input) ? pageId() : null
      const result = originalFetch.apply(this, arguments)
      if (requestedId) result.then(async response => {
        if (sent || activeReaders >= maxReaders) return
        activeReaders++
        let reader
        try {
          reader = response.clone().body?.getReader()
          if (!reader) return
          const chunks = []
          let total = 0
          while (true) {
            const part = await reader.read()
            if (part.done) break
            total += part.value.byteLength
            if (total > maxBytes) return
            chunks.push(part.value)
          }
          const decoder = new TextDecoder()
          const text = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
          inspect(text, requestedId)
        } finally {
          activeReaders--
          if (reader) { try { reader.cancel().catch(() => {}) } catch { /* best effort */ } }
        }
      }).catch(() => {})
      return result
    }
  }
  document.addEventListener('DOMContentLoaded', () => inspect(window.ytInitialPlayerResponse, pageId()))
})()
)MACTUBE_JS";
