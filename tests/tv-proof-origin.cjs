const assert = require('node:assert/strict')
const { TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT, TV_PROOF_CSP, tvProofDocument } = require('../src/main/tvProofOrigin.cjs')
;(async () => {
  assert.equal(new URL(TV_PROOF_PAGE_URL).origin, 'https://www.youtube.com')
  assert.match(TV_PROOF_USER_AGENT, /Macintosh/)
  assert.match(TV_PROOF_CSP, /connect-src 'none'/)
  const page = tvProofDocument({ url: TV_PROOF_PAGE_URL, method: 'GET' })
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('content-security-policy'), TV_PROOF_CSP)
  assert.doesNotMatch(await page.text(), /<script|src=/i)
  for (const request of [
    { url: 'https://www.youtube.com/?x=1', method: 'GET' },
    { url: 'https://www.youtube.com/api/jnn/v1/GenerateIT', method: 'GET' },
    { url: 'https://www.youtube.com/', method: 'POST' },
    { url: 'https://evil.example/', method: 'GET' }
  ]) assert.equal(tvProofDocument(request).status, 403)
  console.log('Locally served TV proof origin is network-denying and isolated (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
