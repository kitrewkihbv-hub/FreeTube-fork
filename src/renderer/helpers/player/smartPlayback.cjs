// Bounded anonymous direct-client selection for MacTube's local watch page.
// A client response is not proof that its CDN URLs will play.
const { directStreamQuality } = require('./directClientSelection.cjs')
const SMART_CLIENTS = ['tv', 'visionos', 'ios', 'android-vr']

function withPlaybackTimeout(work, milliseconds) {
  let timer
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Playback request timed out.')), milliseconds) })
  ]).finally(() => clearTimeout(timer))
}

async function selectSmartClient(id, start, attempt, timeoutMs = 8000) {
  let progressive = null
  const index = Number.isInteger(start) && start >= 0 ? start : 0
  for (let i = index; i < SMART_CLIENTS.length; i++) {
    try {
      const item = await withPlaybackTimeout(() => attempt(SMART_CLIENTS[i]), timeoutMs)
      const data = item?.candidate?.data
      // Keep live, post-live and upcoming videos on the existing player path.
      if (data?.videoDetails?.isLive || data?.videoDetails?.isLiveContent || data?.videoDetails?.isPostLiveDvr || data?.videoDetails?.isUpcoming) continue
      const quality = directStreamQuality(data, id)
      if (quality === 2) return { ...item, smartNextStage: i + 1 }
      if (quality === 1 && !progressive) progressive = { ...item, smartNextStage: i + 1 }
    } catch { /* A client can time out or be rejected; try the next one. */ }
  }
  return progressive
}

// Select once on initial load. Do not remove alternate tracks, so the user
// can still choose another language in the existing audio-track menu.
function originalAudioTrack(tracks) {
  if (!Array.isArray(tracks)) return null
  return tracks.find(track => track?.roles?.includes('main') && !track.roles.includes('description') && !track.roles.includes('dub')) || null
}

module.exports = { SMART_CLIENTS, withPlaybackTimeout, selectSmartClient, originalAudioTrack }
