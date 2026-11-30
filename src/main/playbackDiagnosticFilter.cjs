// Optional, strictly allowlisted renderer diagnostics for local troubleshooting.
// Never forward arbitrary console content, URLs, server text, or identifiers.
const sources = '(?:tv-session|tv-samsung|tv-downgraded|visionos|ios|android-vr|web|authenticated-embedded|embedded|other)'
const fixed = [
  /^\[TV-Playback\] attempt=(?:initial|refresh)$/,
  /^\[TV-Playback\] account=authenticated; (?:candidate|unavailable)$/,
  new RegExp(`^\\[TV-Playback\\] source=${sources}; (?:selected|not-selected)$`),
  /^\[TV-Playback\] source=(?:direct-fallback|direct); (?:not-selected|unavailable|disabled)$/,
  /^\[TV-Playback\] source=web; fallback$/,
  new RegExp(`^\\[TV-Playback\\] media=403; source=${sources}; loaded=(?:true|false)$`),
  /^\[TV-Playback\] media=video-error; code=(?:1|2|3|4|unknown); format=(?:dash|legacy|audio|other); loaded=(?:true|false)$/,
  /^\[TV-Playback\] (?:source=(?:tv-session|tv-samsung|tv-downgraded); )?stage=(?:proof|discovery|player-script|player-request|decipher|details); (?:unavailable|incomplete)$/
]
function safePlaybackDiagnostic(message) {
  return typeof message === 'string' && fixed.some(pattern => pattern.test(message)) ? message : null
}
module.exports = { safePlaybackDiagnostic }
