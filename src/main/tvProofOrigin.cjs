// Static challenge document loaded with Electron's baseURLForDataURL. The
// isolated TV session blocks all renderer network requests; the CSP is an
// additional layer, not a substitute for that request filter.
const TV_PROOF_BASE_URL = 'https://www.youtube.com/'
const TV_PROOF_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)'
const TV_PROOF_CSP = "default-src 'none'; script-src 'unsafe-eval'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
const TV_PROOF_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${TV_PROOF_CSP}"></head><body></body></html>`
const TV_PROOF_PAGE_URL = `data:text/html,${encodeURIComponent(TV_PROOF_HTML)}`
module.exports = { TV_PROOF_BASE_URL, TV_PROOF_PAGE_URL, TV_PROOF_USER_AGENT, TV_PROOF_CSP, TV_PROOF_HTML }
