// The player responses are untrusted. Accept a direct media URL or cipher only
// when it targets YouTube's HTTPS CDN, and never treat a SABR endpoint as DASH.
function isGoogleVideoDirect(format) {
  if (!format || typeof format !== 'object') return false
  const cipher = format.signatureCipher || format.cipher
  let value = format.url
  if (!value && typeof cipher === 'string') value = new URLSearchParams(cipher).get('url')
  if (typeof value !== 'string' || !value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com')) &&
      url.searchParams.get('sabr') !== '1'
  } catch { return false }
}

function isTrustedYouTubeManifest(value) {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com') ||
       url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) && url.searchParams.get('sabr') !== '1'
  } catch { return false }
}

function directStreamQuality(data, videoId) {
  if (data?.playabilityStatus?.status !== 'OK' ||
      (data.videoDetails?.videoId && data.videoDetails.videoId !== videoId)) return 0
  const streams = data.streamingData || {}
  // Live/post-live manifests are handled by the existing live player path.
  if ((data.videoDetails?.isLive || data.videoDetails?.isPostLiveDvr) &&
      (isTrustedYouTubeManifest(streams.hlsManifestUrl) || isTrustedYouTubeManifest(streams.dashManifestUrl))) return 2
  const indexed = (streams.adaptiveFormats || []).filter(format =>
    format.type !== 'FORMAT_STREAM_TYPE_OTF' && !format.drmFamilies?.length && !format.drmTrackType && format.initRange && format.indexRange && isGoogleVideoDirect(format))
  if (indexed.some(format => format.mimeType?.startsWith('audio/')) &&
      indexed.some(format => format.mimeType?.startsWith('video/'))) return 2
  if ((streams.formats || []).some(format => !format.drmFamilies?.length && !format.drmTrackType && isGoogleVideoDirect(format) &&
      format.mimeType?.startsWith('video/') && (format.audioQuality || format.audioBitrate))) return 1
  return 0
}

// iOS first; only prefer a lower-quality progressive response if neither
// client supplies indexed audio/video or a live manifest. No account OAuth.
async function selectDirectClient(attempts, videoId) {
  let progressive = null
  for (const attempt of attempts) {
    try {
      const result = await attempt()
      const quality = directStreamQuality(result?.candidate?.data, videoId)
      if (quality === 2) return result
      if (quality === 1 && !progressive) progressive = result
    } catch {
      // A rejected client is expected; don't log signed URLs or credentials.
    }
  }
  return progressive
}
module.exports = { isGoogleVideoDirect, isTrustedYouTubeManifest, directStreamQuality, selectDirectClient }
