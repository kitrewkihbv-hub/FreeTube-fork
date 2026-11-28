const { isGoogleVideoDirect, directStreamQuality } = require('./directClientSelection.cjs')

// Playback diagnostics must not expose signed URLs, visitor IDs, tokens or
// account information in logs. Server-provided reasons are treated as untrusted.
// Only publish known fixed phrases, never arbitrary server-supplied text.
function safeText(value, secrets = []) {
  if (typeof value !== 'string' || secrets.some(secret => secret && value.includes(secret))) return 'unknown'
  const known = [
    'OK', 'ERROR', 'UNPLAYABLE', 'LOGIN_REQUIRED', 'LIVE_STREAM_OFFLINE',
    'Sign in to confirm your age', 'Sign in to confirm you’re not a bot',
    "Sign in to confirm you're not a bot", 'This video is unavailable',
    'Video unavailable', 'The page needs to be reloaded.',
    'PLAYABILITY_ERROR_CODE_EMBEDDER_IDENTITY_DENIED'
  ]
  return known.includes(value) ? value : 'unrecognized (redacted)'
}
function summarizeCandidate(label, candidate, videoId, secrets = []) {
  const data = candidate?.data
  const status = data?.playabilityStatus
  const streams = data?.streamingData
  const error = status?.errorScreen?.playerErrorMessageRenderer
  const adaptive = Array.isArray(streams?.adaptiveFormats) ? streams.adaptiveFormats : []
  const progressive = Array.isArray(streams?.formats) ? streams.formats : []
  const directCount = [...adaptive, ...progressive].filter(isGoogleVideoDirect).length
  const quality = directStreamQuality(data, videoId)
  return `[Playback-Debug] ${label}: status=${safeText(status?.status, secrets)}; reason=${safeText(status?.reason || error?.reason?.simpleText, secrets)}; code=${safeText(status?.errorCode || error?.errorCode, secrets)}; adaptive=${adaptive.length}; progressive=${progressive.length}; usable-cdn-urls=${directCount}; direct-mode=${quality === 2 ? 'adaptive-or-live' : quality === 1 ? 'progressive' : 'unavailable'}`
}
function summarizeRequestFailure(label, error) {
  const status = typeof error?.message === 'string' ? error.message.match(/\bstatus(?: code)?\s+(\d{3})\b/i)?.[1] : undefined
  return `[Playback-Debug] ${label}: request failed${status ? ` (HTTP ${status})` : ' (network or client error)'}`
}
function observeWebPlayerRequest(init, visitor, token) {
  try {
    const body = JSON.parse(init.body)
    if (body?.context?.client?.clientName !== 'WEB') return null
    const header = new Headers(init.headers).get('x-goog-visitor-id')
    return {
      visitorMatch: typeof visitor === 'string' && visitor.length > 0 && body.context.client.visitorData === visitor && header === visitor,
      tokenMatch: typeof token === 'string' && token.length > 0 && body.serviceIntegrityDimensions?.poToken === token,
    }
  } catch { return null }
}
module.exports = { safeText, summarizeCandidate, summarizeRequestFailure, observeWebPlayerRequest }
