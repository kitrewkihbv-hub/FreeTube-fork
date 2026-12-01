// Unshipped, single-route WebKit/HLS orchestration experiment. No account or
// browser cookies are imported. The extractor and sandboxed solver must be
// provided by the trusted main process; none of these values belong in IPC.
// Inspired by SmartTubeIOS (GPL-3.0, revision 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce),
// but it intentionally excludes its account, token, cache and fallback paths.
const { isTrustedHlsUrl } = require('./nativeIosHlsResolver.cjs')
const { findHlsChallenge, solveHlsN, MAX_PLAYLIST, MAX_PLAYER } = require('./nativeHlsNSolver.cjs')
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'

function playerScriptUrl(id) {
  return typeof id === 'string' && /^[a-f0-9]{8,16}$/.test(id)
    ? `https://www.youtube.com/s/player/${id}/player_es6.vflset/en_US/base.js` : null
}
function err(code) { const error = new Error('WebKit HLS experiment failed'); error.code = code; return error }
async function readBounded(response, max, signal, expectedUrl) {
  // Fetch must itself enforce redirect:error: checking the final response is
  // defense in depth and cannot undo a request already sent to another host.
  if (!response?.ok || response.redirected || (response.url && response.url !== new URL(expectedUrl).href)) throw err('network-failed')
  const length = response.headers?.get('content-length')
  if (length && (!/^\d+$/.test(length) || Number(length) > max)) throw err('response-too-large')
  const reader = response.body?.getReader()
  if (!reader) throw err('invalid-response')
  let total = 0
  const chunks = []
  const cancel = () => { try { reader.cancel().catch(() => {}) } catch { /* best effort */ } }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      if (signal.aborted) throw err('cancelled')
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) throw err('response-too-large')
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw err('invalid-response') }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

/**
 * Obtain ONE WebKit HLS candidate, inspect its master and, when necessary,
 * solve its n challenge. No fallback, authentication, media check or retry.
 * `extract` and `solve` receive abort signals and must tear down their own work;
 * `solve` must run untrusted script in a network-denied, resource-limited
 * renderer. This coordinator's timer cannot stop synchronous JS on its own.
 * Returned manifest and mapping are sensitive and must stay in main/native.
 */
async function resolveWebKitHls(videoId, { extract, fetch: request, solve, signal, timeoutMs = 45000 } = {}) {
  if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) ||
      typeof extract !== 'function' || typeof request !== 'function' || typeof solve !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) return { status: 'invalid-input' }
  if (signal?.aborted) return { status: 'cancelled' }
  const controller = new AbortController()
  let interrupt
  const interrupted = new Promise(resolve => { interrupt = resolve })
  const onAbort = () => { controller.abort(); interrupt({ status: 'cancelled' }) }
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { controller.abort(); interrupt({ status: 'timeout' }) }, timeoutMs)
  try {
    const work = (async () => {
      let candidate
      try { candidate = await extract(videoId, { signal: controller.signal }) } catch { return { status: 'extract-failed' } }
      if (controller.signal.aborted) return { status: 'cancelled' }
      if (!isTrustedHlsUrl(candidate?.manifestUrl)) return { status: 'invalid-manifest' }
      const headers = { 'User-Agent': UA, Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/' }
      let master
      try {
        const response = await request(candidate.manifestUrl, { method: 'GET', headers, credentials: 'omit', redirect: 'error', signal: controller.signal })
        master = await readBounded(response, MAX_PLAYLIST, controller.signal, candidate.manifestUrl)
      } catch (error) { return { status: ['network-failed', 'invalid-response', 'response-too-large'].includes(error?.code) ? error.code : 'network-failed' } }
      if (controller.signal.aborted) return { status: 'cancelled' }
      const challenge = findHlsChallenge(master, candidate.manifestUrl)
      if (challenge.status === 'no-challenge' || challenge.status === 'no-variant') return { status: 'source-ready', manifestUrl: candidate.manifestUrl, mapping: null }
      if (challenge.status !== 'challenge') return { status: 'invalid-playlist' }
      const scriptUrl = playerScriptUrl(candidate.playerId)
      if (!scriptUrl) return { status: 'player-id-unavailable' }
      let script
      try {
        // Deliberately do NOT forward manifest headers or credentials to the player JS URL.
        const response = await request(scriptUrl, { method: 'GET', headers: { 'User-Agent': UA }, credentials: 'omit', redirect: 'error', signal: controller.signal })
        script = await readBounded(response, MAX_PLAYER, controller.signal, scriptUrl)
      } catch (error) { return { status: ['network-failed', 'invalid-response', 'response-too-large'].includes(error?.code) ? error.code : 'network-failed' } }
      if (controller.signal.aborted) return { status: 'cancelled' }
      const result = await solveHlsN({ master, masterUrl: candidate.manifestUrl, playerScript: script, solve, signal: controller.signal })
      if (controller.signal.aborted) return { status: 'cancelled' }
      if (result.status !== 'solved') return { status: 'solver-failed' }
      return { status: 'source-ready', manifestUrl: candidate.manifestUrl, mapping: { unsolved: result.unsolved, solved: result.solved } }
    })()
    return await Promise.race([work, interrupted])
  } catch { return { status: 'unavailable' } } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}
module.exports = { playerScriptUrl, resolveWebKitHls }
