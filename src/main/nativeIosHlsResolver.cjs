// Experimental single-source resolver for the native-player integration.
// Based on the *primary* anonymous iOS request in SmartTubeIOS revision
// 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce (GPL-3.0). This does not include
// its BotGuard provider, WKWebView/session handling, native player, or retries.
// It is used only by the opt-in experiment, not proof of live compatibility.
const IOS_VERSION = '21.26.4'
const PUBLIC_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8'
const PLAYER_URL = `https://youtubei.googleapis.com/youtubei/v1/player?key=${PUBLIC_API_KEY}`
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

function resolverError(code) {
  const error = new Error(`Native iOS HLS request ${code}.`)
  error.code = code
  return error
}

function isTrustedHlsUrl(value) {
  if (typeof value !== 'string' || value.length > 16000) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
      (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com')) &&
      /^\/api\/manifest\/hls_(?:playlist|variant)\//.test(url.pathname)
  } catch { return false }
}

function extractPublicMetadata(data) {
  const info = data?.videoDetails ?? {}
  const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
  const channelId = text(info.channelId, 128)
  const length = typeof info.lengthSeconds === 'string' && /^\d{1,7}$/.test(info.lengthSeconds) ? Number(info.lengthSeconds) : 0
  const familySafe = data?.microformat?.playerMicroformatRenderer?.isFamilySafe
  return {
    title: text(info.title, 500),
    author: text(info.author, 500),
    channelId: /^[A-Za-z0-9_-]{1,128}$/.test(channelId) ? channelId : '',
    duration: Number.isSafeInteger(length) && length <= 604800 ? length : 0,
    familySafe: typeof familySafe === 'boolean' ? familySafe : null,
    live: info.isLiveContent === true
  }
}

async function readBoundedResponse(response, signal) {
  const length = response.headers?.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) throw resolverError('response-too-large')
  const reader = response.body?.getReader()
  if (!reader) throw resolverError('invalid-response')
  const chunks = []
  let total = 0
  try {
    while (true) {
      if (signal.aborted) throw resolverError('cancelled')
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) throw resolverError('response-too-large')
      chunks.push(value)
    }
  } finally {
    // Cancellation is best effort; don't wait for a misbehaving stream.
    reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return new TextDecoder().decode(bytes)
}

/**
 * Make exactly one anonymous iOS /player request, selecting only HLS.
 * @param {string} videoId
 * @param {{ fetch: Function, osVersion?: string, signal?: AbortSignal, timeoutMs?: number }} options
 * @returns {Promise<{manifestUrl: string, metadata: object}>} Sensitive URL: do not log it.
 */
async function resolveNativeIosHls(videoId, { fetch: request, osVersion = '14.0.0', signal, timeoutMs = 8000 } = {}) {
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw resolverError('invalid-video')
  if (typeof request !== 'function' || !/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(osVersion) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw resolverError('invalid-input')
  if (signal?.aborted) throw resolverError('cancelled')
  const abort = new AbortController()
  let rejectCancelled
  const interrupted = new Promise((_, reject) => { rejectCancelled = reject })
  const cancel = () => { abort.abort(); rejectCancelled(resolverError('cancelled')) }
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(() => { abort.abort(); rejectCancelled(resolverError('timeout')) }, timeoutMs)
  const osUA = osVersion.replaceAll('.', '_')
  const body = {
    context: { client: { hl: 'en', gl: 'US', clientName: 'iOS', clientVersion: IOS_VERSION, deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion, clientScreen: 'WATCH' } },
    videoId, racyCheckOk: true, contentCheckOk: true
  }
  try {
    const operation = (async () => {
      const response = await request(PLAYER_URL, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: abort.signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': `com.google.ios.youtube/${IOS_VERSION} (iPhone16,2; U; CPU iOS ${osUA} like Mac OS X;)`, 'X-YouTube-Client-Name': '5', 'X-YouTube-Client-Version': IOS_VERSION },
        body: JSON.stringify(body)
      })
      if (abort.signal.aborted) throw resolverError('cancelled')
      if (!response?.ok) throw resolverError('request-failed')
      let data
      try { data = JSON.parse(await readBoundedResponse(response, abort.signal)) } catch (error) {
        if (error?.code) throw error
        throw resolverError('invalid-response')
      }
      if (abort.signal.aborted) throw resolverError('cancelled')
      // Fixed categories only: never propagate the server's reason, response or URL.
      if (data?.playabilityStatus?.status !== 'OK') throw resolverError('playability-not-ok')
      if (data?.videoDetails?.videoId !== videoId) throw resolverError('video-mismatch')
      const manifest = data?.streamingData?.hlsManifestUrl
      if (typeof manifest !== 'string' || !manifest) throw resolverError('hls-missing')
      if (!isTrustedHlsUrl(manifest)) throw resolverError('hls-untrusted')
      return { manifestUrl: manifest, metadata: extractPublicMetadata(data) }
    })()
    return await Promise.race([operation, interrupted])
  } catch (error) {
    // Raw fetch/parse errors can include signed URLs or other sensitive data.
    if (['invalid-response', 'response-too-large', 'playability-not-ok', 'video-mismatch', 'hls-missing', 'hls-untrusted', 'request-failed', 'cancelled', 'timeout'].includes(error?.code)) throw error
    throw resolverError('request-failed')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    abort.abort()
  }
}
module.exports = { IOS_VERSION, PLAYER_URL, MAX_RESPONSE_BYTES, isTrustedHlsUrl, resolveNativeIosHls }
