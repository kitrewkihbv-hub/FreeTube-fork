// Experimental signed-in Web fallback, only after the specific anonymous bot
// verification response. The checks establish response shape, not playback.
function isBotVerificationResponse(data) {
  const status = data?.playabilityStatus
  const reason = status?.reason || status?.errorScreen?.playerErrorMessageRenderer?.reason?.simpleText
  return status?.status === 'LOGIN_REQUIRED' &&
    (reason === 'Sign in to confirm you’re not a bot' || reason === "Sign in to confirm you're not a bot")
}

function isUsableAuthenticatedWebSabr(data, videoId) {
  const details = data?.videoDetails
  const streams = data?.streamingData
  const config = data?.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig?.videoPlaybackUstreamerConfig
  if (data?.playabilityStatus?.status !== 'OK' || details?.videoId !== videoId ||
      details.isLive || details.isLiveContent || details.isPostLiveDvr || details.isUpcoming ||
      typeof config !== 'string' || !config || !Array.isArray(streams?.adaptiveFormats)) return false
  if (!streams.adaptiveFormats.some(f => f?.mimeType?.startsWith('audio/')) ||
      !streams.adaptiveFormats.some(f => f?.mimeType?.startsWith('video/'))) return false
  try {
    const url = new URL(streams.serverAbrStreamingUrl)
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com'))
  } catch { return false }
}

module.exports = { isBotVerificationResponse, isUsableAuthenticatedWebSabr }
