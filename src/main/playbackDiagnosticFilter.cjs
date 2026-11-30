// Optional, strictly allowlisted renderer diagnostics for local troubleshooting.
// Never forward arbitrary console content, URLs, server text, or identifiers.
const sources = '(?:tv-session|tv-samsung|tv-downgraded|visionos|ios|android-vr|web|authenticated-embedded|embedded|other)'
const fixed = [
  /^\[TV-Playback\] attempt=(?:initial|refresh)$/,
  /^\[TV-Playback\] account=authenticated; (?:candidate|unavailable)$/,
  new RegExp(`^\\[TV-Playback\\] source=${sources}; (?:selected|not-selected)$`),
  /^\[TV-Playback\] source=(?:direct-fallback|direct); (?:not-selected|unavailable|disabled)$/,
  /^\[TV-Playback\] source=web; (?:fallback|preferred)$/,
  /^\[TV-Playback\] recovery=smart-after-web$/,
  new RegExp(`^\\[TV-Playback\\] media=403; source=${sources}; loaded=(?:true|false)$`),
  /^\[TV-Playback\] media=video-error; code=(?:1|2|3|4|unknown); format=(?:dash|legacy|audio|other); loaded=(?:true|false)$/,
  /^\[TV-Playback\] formats; dash=(?:true|false); legacy=(?:true|false); initial=(?:dash|legacy|audio)$/,
  /^\[TV-Playback\] recovery=existing-dash$/,
  /^\[TV-Playback\] legacy-codec=(?:probably|maybe|unsupported)$/,
  /^\[TV-Playback\] (?:source=(?:tv-session|tv-samsung|tv-downgraded); )?stage=(?:proof|discovery|player-script|player-request|decipher|details); (?:unavailable|incomplete)$/
]
function safePlaybackDiagnostic(message) {
  return typeof message === 'string' && fixed.some(pattern => pattern.test(message)) ? message : null
}
// Native progressive playback bypasses Shaka's network callbacks. Only emit
// a status for an actual media request to the HTTPS YouTube CDN, never a URL,
// headers, response body, error string, account identifier, or other request.
function nativeMediaStatusDiagnostic(details) {
  if (details?.resourceType !== 'media' || !Number.isInteger(details.statusCode) || details.statusCode < 400 || details.statusCode > 599) return null
  try {
    const url = new URL(details.url)
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !(url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com')) || url.pathname !== '/videoplayback') return null
    return `[TV-Playback] native-media; http=${details.statusCode}`
  } catch { return null }
}
module.exports = { safePlaybackDiagnostic, nativeMediaStatusDiagnostic }
