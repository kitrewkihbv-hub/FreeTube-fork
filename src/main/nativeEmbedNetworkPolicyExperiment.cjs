// Unshipped, deliberately restrictive WKContentRuleList candidate for an
// anonymous YouTube iframe. NOT wired into any app and NOT proven to contain
// all WebKit channels, DNS, WebRTC or compromised allowed origins. The allowed
// host set is a conservative starting hypothesis, not a live compatibility or
// security guarantee; legitimate YouTube features and ads may be blocked.
const remoteFilters = Object.freeze([
  '^https://www[.]youtube[.]com/',
  '^https://youtubei[.]googleapis[.]com/',
  '^https://www[.]gstatic[.]com/',
  '^https://googlevideo[.]com/',
  '^https://[a-z0-9-]+[.]googlevideo[.]com/',
  '^https://ytimg[.]com/',
  '^https://[a-z0-9-]+[.]ytimg[.]com/'
])
function createEmbedNetworkRules(wrapperPort) {
  if (!Number.isInteger(wrapperPort) || wrapperPort < 1 || wrapperPort > 65535) throw new TypeError('Invalid wrapper port')
  const filters = [`^http://127[.]0[.]0[.]1:${wrapperPort}/`, ...remoteFilters]
  return [
    { trigger: { 'url-filter': '.*' }, action: { type: 'block' } },
    ...filters.map(filter => ({ trigger: { 'url-filter': filter }, action: { type: 'ignore-previous-rules' } }))
  ]
}
module.exports = { createEmbedNetworkRules }
