const { TV_EMBEDDED_USER_AGENT } = require('../youtubePlayerClients.cjs')
const { SMART_TV_VERSION, SMART_TV_USER_AGENT, SMART_TV_SAMSUNG_VERSION, SMART_TV_SAMSUNG_USER_AGENT, SMART_TV_DOWNGRADED_VERSION, SMART_TV_DOWNGRADED_USER_AGENT } = require('./smartTvIdentity.cjs')

// Keep these in sync with youtubei.js. Renderer fetch cannot reliably set
// User-Agent, so Electron sets them only on matching player requests.
const TV_USER_AGENT = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version'
const VISIONOS_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const IOS_USER_AGENT = 'com.google.ios.youtube/20.11.6 (iPhone10,4; U; CPU iOS 16_7_7 like Mac OS X)'
const ANDROID_VR_USER_AGENT = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'

function configureInnertubeHeaders(requestHeaders, url) {
  const findHeader = name => Object.entries(requestHeaders).find(([key]) => key.toLowerCase() === name)?.[1]
  const setHeader = (name, value) => {
    for (const key of Object.keys(requestHeaders)) {
      if (key.toLowerCase() === name.toLowerCase()) delete requestHeaders[key]
    }
    requestHeaders[name] = value
  }
  const authorization = findHeader('authorization')
  const clientName = findHeader('x-youtube-client-name')
  setHeader('Referer', 'https://www.youtube.com/')
  setHeader('Origin', 'https://www.youtube.com')
  setHeader('Sec-Fetch-Site', 'same-origin')
  setHeader('Sec-Fetch-Mode', 'same-origin')
  setHeader('X-Youtube-Bootstrap-Logged-In', /^Bearer\s/i.test(authorization ?? '') ? 'true' : 'false')
  // Do not rewrite UA for account, history or any other InnerTube endpoint.
  if (new URL(url).pathname === '/youtubei/v1/player') {
    const version = findHeader('x-youtube-client-version')
    const isSmartTv = [SMART_TV_VERSION, SMART_TV_SAMSUNG_VERSION, SMART_TV_DOWNGRADED_VERSION].includes(version)
    if (clientName === '7' && (!authorization || (/^Bearer\s/i.test(authorization) && isSmartTv))) {
      const agent = version === SMART_TV_VERSION ? SMART_TV_USER_AGENT
        : version === SMART_TV_SAMSUNG_VERSION ? SMART_TV_SAMSUNG_USER_AGENT
          : version === SMART_TV_DOWNGRADED_VERSION ? SMART_TV_DOWNGRADED_USER_AGENT : TV_USER_AGENT
      setHeader('User-Agent', agent)
      if (isSmartTv) setHeader('Referer', 'https://www.youtube.com/tv')
    }
    if (clientName === '101' && !authorization) setHeader('User-Agent', VISIONOS_USER_AGENT)
    if (clientName === '5') setHeader('User-Agent', IOS_USER_AGENT)
    if (clientName === '28') setHeader('User-Agent', ANDROID_VR_USER_AGENT)
    if (clientName === '85' && /^Bearer\s/i.test(authorization ?? '')) setHeader('User-Agent', TV_EMBEDDED_USER_AGENT)
  }
  return requestHeaders
}

module.exports = { configureInnertubeHeaders, ANDROID_VR_USER_AGENT, IOS_USER_AGENT, TV_USER_AGENT, VISIONOS_USER_AGENT }
