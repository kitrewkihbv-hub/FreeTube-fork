// Synthetic player discovery only: these checks do not make network requests
// or establish that the current YouTube player works with the solver.
const assert = require('node:assert/strict')
const { downgradedTvPlayerUrl } = require('../src/renderer/helpers/player/downgradedTvPlayer.cjs')
const page = url => JSON.stringify({ player_url: url })
const base = 'https://www.youtube.com/s/player/hash_123/'
for (const kind of ['es6', 'ias']) {
  const normal = `tv-player-${kind}.vflset/tv-player-${kind}.js`
  const tcl = `tv-player-${kind}-tcl.vflset/tv-player-${kind}-tcl.js`
  assert.equal(downgradedTvPlayerUrl(page(`/s/player/hash_123/${normal}`)), base + normal)
  assert.equal(downgradedTvPlayerUrl(page(base + tcl + '?secret=ignored#fragment')), base + normal)
  assert.equal(downgradedTvPlayerUrl(page(`/s/player/hash_123/${normal}`).replaceAll('/', '\\/')), base + normal)
  assert.throws(() => downgradedTvPlayerUrl(page(base + `tv-player-${kind}-tcl.vflset/tv-player-${kind}.js`)), /Unsupported/)
}
for (const value of [
  'https://www.youtube.com.evil.example/s/player/hash/tv-player-es6.vflset/tv-player-es6.js',
  'https://user@www.youtube.com/s/player/hash/tv-player-es6.vflset/tv-player-es6.js',
  'http://www.youtube.com/s/player/hash/tv-player-es6.vflset/tv-player-es6.js',
  'https://www.youtube.com:444/s/player/hash/tv-player-es6.vflset/tv-player-es6.js',
  'https://www.youtube.com/s/player/hash/player_es6.vflset/en_US/base.js',
  'https://www.youtube.com/s/player/hash/tv-player-es6.vflset/evil.js'
]) assert.throws(() => downgradedTvPlayerUrl(page(value)))
assert.throws(() => downgradedTvPlayerUrl('{}'), /unavailable/)
assert.throws(() => downgradedTvPlayerUrl('x'.repeat(5_000_001)), /unavailable/)
assert.throws(() => downgradedTvPlayerUrl('{"player_url":"\\uZZZZ"}'), /unavailable/)
console.log('Synthetic downgraded TV player URL discovery tests passed')
