// Unshipped HLS n-challenge experiment. Inspired by SmartTubeIOS's WebKit
// HLS extraction (GPL-3.0, revision 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce).
// No network access and no code execution here: `solve` MUST execute player
// script in a separate, network-denied sandbox with its own CPU/time limit.
// A JS timer cannot interrupt a synchronous solver that blocks the event loop.
const { isTrustedHlsUrl } = require('./nativeIosHlsResolver.cjs')
const MAX_PLAYLIST = 1024 * 1024
const MAX_PLAYER = 4 * 1024 * 1024
const SAFE_CHALLENGE = /^[A-Za-z0-9_-]{1,256}$/

function isTrustedChild(value, base) {
  try {
    const url = new URL(value, base)
    if (url.href.length > 16000 || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !(url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com'))) return null
    return url
  } catch { return null }
}

// Only inspect a master playlist's first STREAM-INF URI, as a deliberately
// narrow single-route probe. Do not fetch the returned child URL here.
function findHlsChallenge(master, masterUrl) {
  if (typeof master !== 'string' || Buffer.byteLength(master, 'utf8') > MAX_PLAYLIST || !isTrustedHlsUrl(masterUrl)) return { status: 'invalid-input' }
  const lines = master.split(/\r?\n/)
  if (lines[0]?.trim() !== '#EXTM3U' || lines.length > 20000 || lines.some(line => line.trim().startsWith('#EXT-X-DEFINE:'))) return { status: 'invalid-playlist' }
  let awaitingVariant = false
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      if (awaitingVariant) return { status: 'invalid-playlist' }
      awaitingVariant = true
      continue
    }
    if (line.startsWith('#')) continue
    if (!awaitingVariant) return { status: 'invalid-playlist' }
    const child = isTrustedChild(line, masterUrl)
    if (!child) return { status: 'invalid-playlist' }
    const segments = child.pathname.split('/')
    const occurrences = []
    for (let i = 0; i + 2 < segments.length; i++) {
      if (segments[i] === 'n') occurrences.push(segments[i + 1])
    }
    if (!occurrences.length) return { status: 'no-challenge' }
    if (occurrences.length !== 1 || !SAFE_CHALLENGE.test(occurrences[0])) return { status: 'invalid-playlist' }
    return { status: 'challenge', value: occurrences[0] }
  }
  return { status: awaitingVariant ? 'invalid-playlist' : 'no-variant' }
}

async function solveHlsN({ master, masterUrl, playerScript, solve, signal, timeoutMs = 10000 }) {
  const challenge = findHlsChallenge(master, masterUrl)
  if (challenge.status !== 'challenge') return challenge
  if (typeof playerScript !== 'string' || !playerScript || Buffer.byteLength(playerScript, 'utf8') > MAX_PLAYER ||
      typeof solve !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) return { status: 'invalid-input' }
  if (signal?.aborted) return { status: 'cancelled' }
  const controller = new AbortController()
  let finishInterrupt
  const interrupted = new Promise(resolve => { finishInterrupt = resolve })
  const onAbort = () => { controller.abort(); finishInterrupt({ status: 'cancelled' }) }
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { controller.abort(); finishInterrupt({ status: 'timeout' }) }, timeoutMs)
  try {
    const input = { type: 'player', player: playerScript, requests: [{ type: 'n', challenges: [challenge.value] }] }
    const operation = Promise.resolve().then(() => controller.signal.aborted ? null : solve(input, { signal: controller.signal })).then(result => {
      const response = result?.type === 'result' && result.responses?.[0]
      const solved = response?.type === 'result' ? response.data?.[challenge.value] : null
      if (typeof solved !== 'string' || !SAFE_CHALLENGE.test(solved) || solved === challenge.value) return { status: 'solver-failed' }
      return { status: 'solved', unsolved: challenge.value, solved }
    }, () => ({ status: 'solver-failed' }))
    return await Promise.race([operation, interrupted])
  } catch { return { status: 'solver-failed' } } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}
module.exports = { MAX_PLAYLIST, MAX_PLAYER, findHlsChallenge, solveHlsN }
