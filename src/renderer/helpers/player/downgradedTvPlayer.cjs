// Player discovery for SmartTube's TV_DOWNGRADED client, based on
// MediaServiceCore revision 3e82ef2096cd46850c9f8e90e901b5e7cb64269d.
// This helper does not fetch, execute or cache remote code.
function downgradedTvPlayerUrl(tvHtml) {
  if (typeof tvHtml !== 'string' || tvHtml.length > 5_000_000) throw new Error('TV player configuration unavailable')
  const encoded = tvHtml.match(/"player_url"\s*:\s*("(?:[^"\\]|\\.)*")/)?.[1]
  let value
  try { value = JSON.parse(encoded) } catch { throw new Error('TV player configuration unavailable') }
  return normalizeDowngradedTvPlayerUrl(value)
}
function normalizeDowngradedTvPlayerUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) throw new Error('TV player configuration unavailable')
  let url
  try { url = new URL(value, 'https://www.youtube.com') } catch { throw new Error('Untrusted TV player URL') }
  if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.port || url.username || url.password) throw new Error('Untrusted TV player URL')
  // Upstream's non-TCL extractor removes the TCL suffix from the actual
  // player URL. It does not substitute youtubei.js's unrelated Web hash.
  const match = url.pathname.match(/^\/s\/player\/([a-zA-Z0-9_-]+)\/(tv-player-(?:es6|ias))(?:-tcl)?\.vflset\/\2(?:-tcl)?\.js$/)
  if (!match) throw new Error('Unsupported TV player URL')
  // Reject mismatched suffixes instead of silently repairing malformed URLs.
  const segment = url.pathname.slice(`/s/player/${match[1]}/`.length)
  if (!new RegExp(`^${match[2]}(-tcl)?\\.vflset/${match[2]}\\1\\.js$`).test(segment)) throw new Error('Unsupported TV player URL')
  url.pathname = `/s/player/${match[1]}/${match[2]}.vflset/${match[2]}.js`
  url.search = ''
  url.hash = ''
  return url.toString()
}
module.exports = { downgradedTvPlayerUrl, normalizeDowngradedTvPlayerUrl }
