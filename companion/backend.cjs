// Independent playback-selection logic, inspired by SmartTube's bounded
// multi-client approach. Does not import MacTube's account or player code.
const CLIENTS = ['TV', 'WEB', 'VISIONOS', 'IOS', 'ANDROID_VR']
function videoId(value) {
  if (typeof value !== 'string') return null
  const input = value.trim()
  if (/^[A-Za-z0-9_-]{11}$/.test(input)) return input
  try {
    const u = new URL(input)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    let id
    if (u.hostname === 'youtu.be') id = u.pathname.split('/')[1]
    else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(u.hostname)) {
      id = u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null
  } catch { return null }
}
function cdnUrl(value) {
  try {
    const u = new URL(value)
    return u.protocol === 'https:' && !u.username && !u.password &&
      (u.hostname === 'googlevideo.com' || u.hostname.endsWith('.googlevideo.com')) && u.searchParams.get('sabr') !== '1'
  } catch { return false }
}
function directFormat(format) {
  if (!format || typeof format !== 'object' || format.is_type_otf || format.drm_families?.length) return false
  let url = format.url
  if (!url) url = new URLSearchParams(format.signature_cipher || format.cipher || '').get('url')
  return cdnUrl(url)
}
function quality(info) {
  if (info?.playability_status?.status !== 'OK' || info.basic_info?.is_live || info.basic_info?.is_live_content || info.basic_info?.is_post_live_dvr) return 0
  const formats = (info.streaming_data?.adaptive_formats || []).filter(f => directFormat(f) && f.init_range && f.index_range)
  if (formats.some(f => f.has_audio) && formats.some(f => f.has_video)) return 2
  if ((info.streaming_data?.formats || []).some(f => f.has_audio && f.has_video && directFormat(f))) return 1
  return 0
}
function sanitizeSearch(items) {
  return (Array.isArray(items) ? items : []).filter(item => item.type === 'Video' && videoId(item.video_id))
    .slice(0, 30).map(item => ({
      id: item.video_id,
      title: String(item.title?.text || item.title || 'Untitled video').slice(0, 240),
      author: String(item.author?.name || '').slice(0, 160),
      duration: String(item.duration?.text || '').slice(0, 30),
      // Use a predictable image URL rather than trusting arbitrary response URLs.
      thumbnail: `https://i.ytimg.com/vi/${item.video_id}/mqdefault.jpg`,
    }))
}
async function selectPlayable({ id, start = 0, getInfo, makeMedia, notify = () => {} }) {
  if (!videoId(id) || id !== videoId(id)) throw Error('Enter a valid YouTube video link or video ID.')
  if (!Number.isInteger(start) || start < 0 || start >= CLIENTS.length) throw Error('No more playback sources are available.')
  for (let i = start; i < CLIENTS.length; i++) {
    const client = CLIENTS[i]
    notify(client)
    try {
      const { info, session } = await getInfo(client, id)
      if (info.basic_info?.id && info.basic_info.id !== id) continue
      const rank = quality(info)
      if (!rank) continue
      const media = await makeMedia(info, session, rank)
      if (!media) continue
      return { ...media, client, next: i + 1, title: String(info.basic_info?.title || 'Video').slice(0, 240), author: String(info.basic_info?.author || '').slice(0, 160) }
    } catch { /* This source was rejected or timed out. Try the next source. */ }
  }
  throw Error('No supported direct streams were returned. YouTube may have rejected these clients.')
}
module.exports = { CLIENTS, videoId, cdnUrl, directFormat, quality, sanitizeSearch, selectPlayable }
