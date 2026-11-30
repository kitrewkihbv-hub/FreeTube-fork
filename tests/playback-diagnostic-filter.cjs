const assert = require('node:assert/strict')
const { safePlaybackDiagnostic } = require('../src/main/playbackDiagnosticFilter.cjs')
for (const message of [
  '[TV-Playback] attempt=initial',
  '[TV-Playback] attempt=refresh',
  '[TV-Playback] account=authenticated; candidate',
  '[TV-Playback] account=authenticated; unavailable',
  '[TV-Playback] source=tv-session; selected',
  '[TV-Playback] source=tv-downgraded; stage=player-request; unavailable',
  '[TV-Playback] stage=proof; unavailable',
  '[TV-Playback] media=403; source=ios; loaded=true',
  '[TV-Playback] media=video-error; code=4; format=legacy; loaded=false',
  '[TV-Playback] source=direct-fallback; unavailable',
  '[TV-Playback] source=web; fallback'
]) assert.equal(safePlaybackDiagnostic(message), message)
for (const message of [
  '[TV-Playback] source=tv-session; selected https://example.test/?token=secret',
  '[TV-Playback] media=403; source=https://secret; loaded=true',
  '[TV-Playback] media=video-error; code=4; format=legacy; loaded=false secret',
  '[TV-Playback] stage=secret; unavailable',
  '[PO-Token] secret',
  'arbitrary sensitive log',
  null
]) assert.equal(safePlaybackDiagnostic(message), null)
console.log('Playback diagnostic allowlist tests passed')
