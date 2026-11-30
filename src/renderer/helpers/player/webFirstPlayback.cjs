// Prefer Web SABR only when it provides the fields used by the normal watch
// path. A response cannot guarantee that the subsequent media requests work.
function usableWebSabr(result) {
  const info = result?.info
  const basic = info?.basic_info
  const streams = info?.streaming_data
  return info?.playability_status?.status === 'OK' &&
    !!basic && !basic.is_live && !basic.is_live_content && !basic.is_post_live_dvr && !basic.is_upcoming &&
    !!info.primary_info && !!info.secondary_info?.owner && Array.isArray(info.secondary_info?.metadata?.rows) &&
    Array.isArray(streams?.adaptive_formats) && streams.adaptive_formats.length > 0 &&
    !!streams.server_abr_streaming_url && typeof result.poToken === 'string' && !!result.poToken &&
    !!info.player_config?.media_common_config?.media_ustreamer_request_config?.video_playback_ustreamer_config
}

async function chooseWebFirst({ enabled, tryWeb, trySmart, isCurrent = () => true }) {
  if (enabled) {
    try {
      const result = await tryWeb()
      if (!isCurrent()) throw Error('Watch changed')
      if (usableWebSabr(result)) {
        console.warn('[TV-Playback] source=web; preferred')
        return { ...result, webFirst: true }
      }
    } catch {
      // Web can be unavailable or need sign-in; the normal Smart path below
      // still tries the signed-in TV player and its existing fallbacks.
    }
    if (!isCurrent()) throw Error('Watch changed')
    console.warn('[TV-Playback] source=web; not-selected')
  }
  return trySmart()
}

module.exports = { usableWebSabr, chooseWebFirst }
