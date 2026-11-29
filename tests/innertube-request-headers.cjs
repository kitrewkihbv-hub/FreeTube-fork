const assert = require('node:assert/strict')
const { configureInnertubeHeaders, ANDROID_VR_USER_AGENT, IOS_USER_AGENT, TV_USER_AGENT, VISIONOS_USER_AGENT } = require('../src/main/innertubeRequestHeaders.cjs')
const { TV_EMBEDDED_USER_AGENT } = require('../src/youtubePlayerClients.cjs')
const { SMART_TV_VERSION, SMART_TV_USER_AGENT } = require('../src/main/smartTvIdentity.cjs')

;(async () => {
  const { Constants } = await import('youtubei.js')
  assert.equal(IOS_USER_AGENT, Constants.CLIENTS.IOS.USER_AGENT, 'iOS HTTP UA must match the pinned youtubei.js client')
  assert.equal(ANDROID_VR_USER_AGENT, Constants.CLIENTS.ANDROID_VR.USER_AGENT, 'VR HTTP UA must match the pinned youtubei.js client')
  assert.equal(TV_USER_AGENT, Constants.CLIENTS.TV.USER_AGENT)
  assert.equal(VISIONOS_USER_AGENT, Constants.CLIENTS.VISIONOS.USER_AGENT)
  for (const [client, agent] of [['7', TV_USER_AGENT], ['101', VISIONOS_USER_AGENT]]) {
    const headers = { 'x-youtube-client-name': client, 'User-Agent': 'browser' }
    configureInnertubeHeaders(headers, 'https://www.youtube.com/youtubei/v1/player')
    assert.equal(headers['User-Agent'], agent)
    const account = { 'x-youtube-client-name': client, 'User-Agent': 'browser', Authorization: 'Bearer example' }
    configureInnertubeHeaders(account, 'https://www.youtube.com/youtubei/v1/player')
    assert.equal(account['User-Agent'], 'browser')
  }
  const smartTv = { 'x-youtube-client-name': '7', 'x-youtube-client-version': SMART_TV_VERSION, 'User-Agent': 'browser' }
  configureInnertubeHeaders(smartTv, 'https://www.youtube.com/youtubei/v1/player')
  assert.equal(smartTv['User-Agent'], SMART_TV_USER_AGENT)
  const signedSmartTv = { 'x-youtube-client-name': '7', 'x-youtube-client-version': SMART_TV_VERSION, Authorization: 'Bearer account', 'User-Agent': 'browser' }
  configureInnertubeHeaders(signedSmartTv, 'https://www.youtube.com/youtubei/v1/player')
  assert.equal(signedSmartTv['User-Agent'], SMART_TV_USER_AGENT)
  assert.equal(signedSmartTv.Referer, 'https://www.youtube.com/tv')
  const ios = { 'x-youtube-client-name': '5', 'user-agent': 'browser' }
  configureInnertubeHeaders(ios, 'https://www.youtube.com/youtubei/v1/player')
  assert.equal(ios['User-Agent'], IOS_USER_AGENT)
  const iosBrowse = { 'x-youtube-client-name': '5', 'User-Agent': 'browser' }
  configureInnertubeHeaders(iosBrowse, 'https://www.youtube.com/youtubei/v1/browse')
  assert.equal(iosBrowse['User-Agent'], 'browser')
  const embedded = { referer: 'file://wrong', origin: 'null', 'x-youtube-client-name': '56', 'user-agent': 'browser' }
  configureInnertubeHeaders(embedded, 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false')
  assert.equal(embedded.Referer, 'https://www.youtube.com/')
  assert.equal(embedded.Origin, 'https://www.youtube.com')
  assert.equal(embedded.referer, undefined)
  assert.equal(embedded.origin, undefined)
  assert.equal(embedded['user-agent'], 'browser')
  assert.equal(embedded['X-Youtube-Bootstrap-Logged-In'], 'false')
  const vr = { 'X-YouTube-Client-Name': '28', 'user-agent': 'browser', Authorization: 'Bearer sample' }
  configureInnertubeHeaders(vr, 'https://www.youtube.com/youtubei/v1/player?alt=json')
  assert.equal(vr['User-Agent'], ANDROID_VR_USER_AGENT)
  assert.equal(vr['user-agent'], undefined)
  assert.equal(vr.Authorization, 'Bearer sample')
  assert.equal(vr['X-Youtube-Bootstrap-Logged-In'], 'true')
  const tv = { 'x-youtube-client-name': '85', 'user-agent': 'browser', authorization: 'Bearer test' }
  configureInnertubeHeaders(tv, 'https://www.youtube.com/youtubei/v1/player')
  assert.equal(tv['User-Agent'], TV_EMBEDDED_USER_AGENT)
  assert.equal(tv.Origin, 'https://www.youtube.com')
  assert.equal(tv.Referer, 'https://www.youtube.com/')
  assert.equal(tv['X-Youtube-Bootstrap-Logged-In'], 'true')
  const anonymousTv = { 'x-youtube-client-name': '85', 'User-Agent': 'browser' }
  configureInnertubeHeaders(anonymousTv, 'https://www.youtube.com/youtubei/v1/player')
  assert.equal(anonymousTv['User-Agent'], 'browser')
  const tvBrowse = { 'x-youtube-client-name': '85', 'User-Agent': 'browser', Authorization: 'Bearer test' }
  configureInnertubeHeaders(tvBrowse, 'https://www.youtube.com/youtubei/v1/browse')
  assert.equal(tvBrowse['User-Agent'], 'browser', 'account requests keep their own user agent')
  const browse = { 'X-YouTube-Client-Name': '28', 'User-Agent': 'browser' }
  configureInnertubeHeaders(browse, 'https://www.youtube.com/youtubei/v1/browse')
  assert.equal(browse['User-Agent'], 'browser', 'the VR UA is scoped only to the player endpoint')
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  assert.match(main, /if \(url\.startsWith\('https:\/\/www\.youtube\.com\/youtubei\/'\)\)\s*\{[\s\S]*?configureInnertubeHeaders\(requestHeaders, url\)/)
  console.log('YouTube request header tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
