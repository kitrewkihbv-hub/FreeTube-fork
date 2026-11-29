// Parse GenerateIT without logging its contents. Only accept the documented
// array response with a bounded integrity token in its first element.
const MAX_INTEGRITY_TOKEN_LENGTH = 100_000
const TV_INTEGRITY_ENDPOINTS = Object.freeze([
  'https://www.youtube.com/api/jnn/v1/GenerateIT',
  'https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT'
])

function parseTvIntegrity(text) {
  let value
  try { value = JSON.parse(text) } catch { return { category: 'invalid-json' } }
  if (!Array.isArray(value)) return { category: 'not-array' }
  if (!value.length) return { category: 'empty-array' }
  if (value[0] === null) return { category: 'null-token' }
  if (typeof value[0] !== 'string') return { category: 'non-string-token' }
  if (!value[0]) return { category: 'empty-token' }
  if (value[0].length > MAX_INTEGRITY_TOKEN_LENGTH) return { category: 'oversized-token' }
  return { token: value[0] }
}

module.exports = { MAX_INTEGRITY_TOKEN_LENGTH, TV_INTEGRITY_ENDPOINTS, parseTvIntegrity }
