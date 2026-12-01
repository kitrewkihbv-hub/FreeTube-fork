// Offline string-policy tests only. They do not prove WKWebView containment.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createEmbedNetworkRules } = require('../src/main/nativeEmbedNetworkPolicyExperiment.cjs')
for (const value of [0, -1, 65536, 1.1, '123', null, undefined]) assert.throws(() => createEmbedNetworkRules(value), /Invalid wrapper port/)
const rules = createEmbedNetworkRules(12345)
assert.equal(rules[0].action.type, 'block')
assert(rules.slice(1).every(rule => rule.action.type === 'ignore-previous-rules'))
const allows = value => rules.slice(1).some(rule => new RegExp(rule.trigger['url-filter'], 'i').test(value))
for (const value of [
  'http://127.0.0.1:12345/v1/x', 'https://www.youtube.com/embed/abcdefghijk',
  'https://youtubei.googleapis.com/youtubei/v1/player', 'https://www.gstatic.com/x',
  'https://r1---sn-test.googlevideo.com/videoplayback', 'https://i.ytimg.com/x'
]) assert(allows(value), value)
for (const value of [
  'http://127.0.0.1:12346/x', 'http://localhost:12345/x', 'https://www.youtube.com.evil.invalid/x',
  'https://www.youtube.com@evil.invalid/x', 'https://evil.invalid@www.youtube.com/x',
  'https://www.youtube.com:444/x', 'http://www.youtube.com/x', 'file:///etc/passwd',
  'https://evilgooglevideo.com/x', 'https://googlevideo.com.evil.invalid/x',
  'https://one.two.googlevideo.com/x', 'wss://www.youtube.com/x'
]) assert(!allows(value), value)
assert.doesNotMatch(fs.readFileSync('src/main/index.js', 'utf8'), /nativeEmbedNetworkPolicyExperiment/)
console.log('Offline unshipped embed network-filter pattern tests passed')
