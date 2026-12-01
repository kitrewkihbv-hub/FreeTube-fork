// Pure offline document construction tests. No YouTube or network requests.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createAnonymousEmbedDocument } = require('../src/main/nativeYoutubeEmbedExperiment.cjs')
const id = 'abcdefghijk'
const result = createAnonymousEmbedDocument(id, { wrapperPort: 24123 })
assert.equal(result.baseUrl, 'http://127.0.0.1:24123/')
const url = new URL(result.embedUrl)
assert.equal(url.origin, 'https://www.youtube.com')
assert.equal(url.pathname, `/embed/${id}`)
assert.deepEqual(Object.fromEntries(url.searchParams), { playsinline: '1', controls: '1', rel: '0', autoplay: '0' })
assert.equal((result.html.match(/<iframe\b/g) || []).length, 1)
assert.match(result.html, /Content-Security-Policy/)
assert.match(result.html, /frame-src https:\/\/www\.youtube\.com/)
assert.match(result.html, /src="https:\/\/www\.youtube\.com\/embed\/abcdefghijk\?playsinline=1&amp;controls=1&amp;rel=0&amp;autoplay=0"/)
assert.doesNotMatch(result.html, /<script|<form|window\.webkit|cookie|authorization/i)
assert.equal(new URL(createAnonymousEmbedDocument(id, { wrapperPort: 5, autoplay: true }).embedUrl).searchParams.get('autoplay'), '1')
for (const bad of ['', 'short', 'abcdefghijk/', 'abcdefghijk?', 'abcdefghij<', '../abcdefgh', 'https://evil.invalid', 'abcdefghij\n', null, 123]) {
  assert.throws(() => createAnonymousEmbedDocument(bad, { wrapperPort: 12 }), /Invalid embed input/)
}
for (const port of [0, -1, 65536, 1.5, Infinity, NaN, '123', null, undefined]) {
  assert.throws(() => createAnonymousEmbedDocument(id, { wrapperPort: port }), /Invalid embed input/)
}
for (const autoplay of ['true', 1, null]) assert.throws(() => createAnonymousEmbedDocument(id, { wrapperPort: 1, autoplay }), /Invalid embed input/)
assert.doesNotMatch(fs.readFileSync('src/main/index.js', 'utf8'), /nativeYoutubeEmbedExperiment/)
console.log('Unshipped anonymous YouTube embed document policy tests passed offline')
