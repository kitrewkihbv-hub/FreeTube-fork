const assert = require('node:assert/strict')
const { safePlaybackDiagnostic, nativeMediaStatusDiagnostic } = require('../src/main/playbackDiagnosticFilter.cjs')
for (const message of [
  '[TV-Playback] attempt=initial',
  '[TV-Playback] attempt=refresh',
  '[TV-Playback] account=authenticated; candidate',
  '[TV-Playback] account=authenticated; unavailable',
  '[TV-Playback] web-account=selected',
  '[TV-Playback] web-account=unavailable',
  '[TV-Playback] source=tv-session; selected',
  '[TV-Playback] source=tv-downgraded; stage=player-request; unavailable',
  '[TV-Playback] stage=proof; unavailable',
  '[TV-Playback] media=403; source=ios; loaded=true',
  '[TV-Playback] media=video-error; code=4; format=legacy; loaded=false',
  '[TV-Playback] formats; dash=true; legacy=true; initial=legacy',
  '[TV-Playback] recovery=existing-dash',
  '[TV-Playback] legacy-codec=probably',
  '[TV-Playback] source=direct-fallback; unavailable',
  '[TV-Playback] source=web; fallback'
]) assert.equal(safePlaybackDiagnostic(message), message)
for (const message of [
  '[TV-Playback] source=tv-session; selected https://example.test/?token=secret',
  '[TV-Playback] media=403; source=https://secret; loaded=true',
  '[TV-Playback] media=video-error; code=4; format=legacy; loaded=false secret',
  '[TV-Playback] stage=secret; unavailable',
  '[TV-Playback] web-account=selected secret',
  '[PO-Token] secret',
  'arbitrary sensitive log',
  null
]) assert.equal(safePlaybackDiagnostic(message), null)
const media = { resourceType: 'media', statusCode: 403, url: 'https://r1.googlevideo.com/videoplayback?token=SECRET' }
assert.equal(nativeMediaStatusDiagnostic(media), '[TV-Playback] native-media; http=403')
for (const details of [
  { ...media, resourceType: 'xhr' }, { ...media, statusCode: 200 }, { ...media, statusCode: 600 },
  { ...media, url: 'https://googlevideo.com.evil.test/videoplayback' },
  { ...media, url: 'https://r1.googlevideo.com:8443/videoplayback' },
  { ...media, url: 'https://r1.googlevideo.com/other' }, { ...media, url: 'not a URL' }, null
]) assert.equal(nativeMediaStatusDiagnostic(details), null)
console.log('Playback diagnostic allowlist tests passed')
