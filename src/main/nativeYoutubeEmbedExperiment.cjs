// Unshipped anonymous embedded-player experiment. This only constructs an
// inert wrapper; it creates no window, performs no request and is not wired to
// the app. The caller must enforce trusted IPC, WebKit navigation/network
// policy, lifecycle, explicit opt-in and disclosure of YouTube requests/ads.
// No account, token, cookie, arbitrary URL, script or player origin is accepted.
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

function createAnonymousEmbedDocument(videoId, { wrapperPort, autoplay = false } = {}) {
  if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId) ||
      !Number.isInteger(wrapperPort) || wrapperPort < 1 || wrapperPort > 65535 ||
      typeof autoplay !== 'boolean') throw new TypeError('Invalid embed input')
  const url = new URL(`https://www.youtube.com/embed/${videoId}`)
  url.search = new URLSearchParams({ playsinline: '1', controls: '1', rel: '0', autoplay: autoplay ? '1' : '0' }).toString()
  // videoId has a strict ASCII allowlist and every parameter is fixed; the URL
  // cannot contain HTML metacharacters apart from '&', which is escaped here.
  const escapedUrl = url.href.replaceAll('&', '&amp;')
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src https://www.youtube.com; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>html,body,iframe{margin:0;padding:0;border:0;width:100%;height:100%;background:#000}</style></head><body><iframe title="YouTube video" src="${escapedUrl}" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></body></html>`
  // The wrapper origin identifies this local app rather than pretending to be a
  // third-party website. YouTube may reject it; compatibility is unverified.
  return { html, baseUrl: `http://127.0.0.1:${wrapperPort}/`, embedUrl: url.href }
}
module.exports = { createAnonymousEmbedDocument }
