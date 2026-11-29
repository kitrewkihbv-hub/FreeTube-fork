// SmartTube loads a synthetic, network-disabled challenge document with a
// youtube.com base URL. This is only registered in the isolated proof session.
const TV_PROOF_PAGE_URL = 'https://www.youtube.com/'
const TV_PROOF_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)'
const TV_PROOF_CSP = "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
function tvProofDocument(request) {
  if (request?.url !== TV_PROOF_PAGE_URL || request?.method !== 'GET') return new Response('', { status: 403 })
  return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body></body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': TV_PROOF_CSP, 'cache-control': 'no-store' }
  })
}
module.exports = { TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT, TV_PROOF_CSP, tvProofDocument }
