// TV profile and parsing based on MediaServiceCore (MIT), revision
// 3e82ef2096cd46850c9f8e90e901b5e7cb64269d. This does not implement its
// Android WebView or the TCL-specific n-parameter solver.
const SMART_TV_VERSION = '7.20260901.15.00'
const SMART_TV_USER_AGENT = 'Mozilla/5.0 (Linux armeabi-v7a; Android 7.1.2; Fire OS 6.0) Cobalt/22.lts.3.306369-gold (unlike Gecko) v8/8.8.278.8-jit gles Starboard/13, Amazon_ATV_mediatek8695_2019/NS6294 (Amazon, AFTMM, Wireless) com.amazon.firetv.youtube/22.3.r2.v66.0'
const SMART_TV_SAMSUNG_VERSION = '5.20260707'
const SMART_TV_SAMSUNG_USER_AGENT = 'Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1'
const SMART_TV_DOWNGRADED_VERSION = '5.20260901'
const SMART_TV_DOWNGRADED_USER_AGENT = 'Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1'
const SMART_TV_PROFILES = Object.freeze({
  tv: Object.freeze({ version: SMART_TV_VERSION, userAgent: SMART_TV_USER_AGENT }),
  samsung: Object.freeze({ version: SMART_TV_SAMSUNG_VERSION, userAgent: SMART_TV_SAMSUNG_USER_AGENT, osName: 'Tizen', osVersion: '2.4.0', deviceMake: 'Samsung', deviceModel: 'UKS9800' })
})

function field(source, key) {
  const match = source.match(new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`))
  if (!match) return null
  try { return JSON.parse(match[1]) } catch { return null }
}
function bounded(value) { return typeof value === 'string' && value.length > 0 && value.length <= 4096 }
// Read the complete watch object rather than matching past a nested closing brace.
function watchPlayerUrl(source) {
  const marker = /"WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH"\s*:\s*\{/g.exec(source)
  if (!marker) return null
  const start = marker.index + marker[0].length - 1
  let depth = 0, inString = false, escape = false
  for (let i = start; i < source.length && i - start < 100_000; i++) {
    const c = source[i]
    if (inString) {
      if (escape) escape = false
      else if (c === '\\') escape = true
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(source.slice(start, i + 1)).jsUrl } catch { return null }
    }
  }
  return null
}
function parseTvIdentity(configHtml, tvHtml) {
  if (typeof configHtml !== 'string' || typeof tvHtml !== 'string' || configHtml.length > 5_000_000 || tvHtml.length > 5_000_000) throw new Error('TV configuration unavailable')
  const requestKey = field(configHtml, 'challengeRequestKey')
  // Visitor and living-room identifier MUST originate from the same /tv page.
  const visitorData = field(tvHtml, 'visitorData')
  const livingRoomId = field(tvHtml, 'LIVING_ROOM_PO_TOKEN_ID')
  const rawPlayerUrl = watchPlayerUrl(configHtml)
  if (!bounded(requestKey) || !bounded(visitorData) || !bounded(livingRoomId) || !bounded(rawPlayerUrl)) throw new Error('TV configuration unavailable')
  let player
  try { player = new URL(rawPlayerUrl, 'https://www.youtube.com') } catch { throw new Error('Untrusted TV player URL') }
  if (player.protocol !== 'https:' || player.hostname !== 'www.youtube.com' || player.port || player.username || player.password || !/^\/s\/player\/[a-zA-Z0-9_-]+\//.test(player.pathname) || !player.pathname.endsWith('.js')) throw new Error('Untrusted TV player URL')
  return { requestKey, visitorData, livingRoomId, playerUrl: player.toString(), clientVersion: SMART_TV_VERSION, userAgent: SMART_TV_USER_AGENT }
}
function tvAttestationBody() {
  return { context: { client: { clientName: 'TVHTML5', clientVersion: SMART_TV_VERSION } }, engagementType: 'ENGAGEMENT_TYPE_UNBOUND' }
}
// A Web/content proof and TV/session proof are not interchangeable.
function applyTvProofToContext(client, proof, profile = 'tv') {
  if (!client || !Object.hasOwn(SMART_TV_PROFILES, profile) || proof?.kind !== 'tv-session' || !bounded(proof.visitorData) || !bounded(proof.livingRoomId) || !bounded(proof.poToken)) throw new Error('Invalid TV proof binding')
  const { version, userAgent, ...device } = SMART_TV_PROFILES[profile]
  return { ...client, ...device, clientName: 'TVHTML5', clientVersion: version, userAgent, visitorData: proof.visitorData, tvAppInfo: { ...client.tvAppInfo, livingRoomPoTokenId: proof.livingRoomId } }
}
module.exports = { SMART_TV_VERSION, SMART_TV_USER_AGENT, SMART_TV_SAMSUNG_VERSION, SMART_TV_SAMSUNG_USER_AGENT, SMART_TV_DOWNGRADED_VERSION, SMART_TV_DOWNGRADED_USER_AGENT, SMART_TV_PROFILES, parseTvIdentity, tvAttestationBody, applyTvProofToContext }
