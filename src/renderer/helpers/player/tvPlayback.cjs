// SmartTube TV player support. Remote player code is evaluated only through
// the caller's network-disabled sandbox; never execute it in the renderer.
const { isGoogleVideoDirect } = require('./directClientSelection.cjs')
const { SMART_TV_DOWNGRADED_VERSION } = require('../../../main/smartTvIdentity.cjs')

function readFormat(format) {
  const cipher = format.signatureCipher || format.cipher
  const params = typeof cipher === 'string' ? new URLSearchParams(cipher) : null
  const url = format.url || params?.get('url')
  if (!isGoogleVideoDirect({ url })) throw new Error('Untrusted TV media URL')
  const parsed = new URL(url)
  if (parsed.port) throw new Error('Untrusted TV media URL')
  const n = parsed.searchParams.get('n')
  const sig = params?.get('s')
  if (params && (!sig || sig.length > 4096)) throw new Error('Invalid TV signature challenge')
  if (n && n.length > 4096) throw new Error('Invalid TV n challenge')
  return { parsed, n, sig, sp: params?.get('sp') || 'signature' }
}
function tvPlayerScriptUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.username || url.password || url.port || !/^\/s\/player\/[a-zA-Z0-9_-]+\//.test(url.pathname)) throw new Error('Untrusted TV player URL')
  // SmartTube uses the TCL player corresponding to the exact tv_config hash.
  url.pathname = url.pathname.replace(/\/(?:tv-player-(?:es6|ias)(?:-tcl)?\.vflset\/tv-player-(?:es6|ias)(?:-tcl)?\.js|player_(?:es6|ias)\.vflset\/en_US\/base\.js)$/, '/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js')
  if (!/\/tv-player-es6-tcl\.vflset\/tv-player-es6-tcl\.js$/.test(url.pathname)) throw new Error('Unsupported TV player URL')
  url.search = ''; url.hash = ''
  return url.toString()
}
function timestampFromPlayer(source) {
  if (typeof source !== 'string' || source.length > 8_000_000) throw new Error('TV player unavailable')
  const value = source.match(/\bsignatureTimestamp\s*:\s*(\d{5,10})\b/)?.[1]
  if (!value || !Number.isSafeInteger(Number(value))) throw new Error('TV player timestamp unavailable')
  return Number(value)
}
async function createTvPlayer({ source, response, proof, clientVersion, solve }) {
  if (proof?.kind !== 'tv-session' || typeof proof.poToken !== 'string' || !proof.poToken || proof.poToken.length > 4096) throw new Error('Invalid TV proof')
  return createPairedTvPlayer({ source, response, clientVersion, solve, poToken: proof.poToken })
}

// TV_DOWNGRADED is not classified as requiring a TV proof upstream. Never
// accept a Web or TV token in this path: this client is strictly anonymous.
async function createDowngradedTvPlayer({ source, response, solve }) {
  return createPairedTvPlayer({ source, response, clientVersion: SMART_TV_DOWNGRADED_VERSION, solve })
}

async function createPairedTvPlayer({ source, response, clientVersion, solve, poToken }) {
  if (typeof clientVersion !== 'string' || !clientVersion || clientVersion.length > 128) throw new Error('Invalid TV client version')
  const signatureTimestamp = timestampFromPlayer(source)
  const streams = response?.streamingData || {}
  // Preserve all valid audio tracks, but never attach a proof to an untrusted URL.
  const formats = [...(streams.formats || []), ...(streams.adaptiveFormats || [])].filter(isGoogleVideoDirect)
  const ns = new Set(), sigs = new Set()
  for (const format of formats) {
    const { n, sig } = readFormat(format)
    if (n) ns.add(n)
    if (sig) sigs.add(sig)
  }
  if (ns.size + sigs.size > 256) throw new Error('Too many TV player challenges')
  const requests = []
  if (ns.size) requests.push({ type: 'n', challenges: [...ns] })
  if (sigs.size) requests.push({ type: 'sig', challenges: [...sigs] })
  const solutions = { n: Object.create(null), sig: Object.create(null) }
  if (requests.length) {
    const result = await solve({ type: 'player', player: source, requests, output_preprocessed: false })
    if (result?.type !== 'result' || !Array.isArray(result.responses) || result.responses.length !== requests.length) throw new Error('TV player solver failed')
    for (let i = 0; i < requests.length; i++) {
      const part = result.responses[i]
      if (part?.type !== 'result' || !part.data || typeof part.data !== 'object') throw new Error('TV player solver failed')
      for (const challenge of requests[i].challenges) {
        const value = Object.hasOwn(part.data, challenge) ? part.data[challenge] : null
        if (typeof value !== 'string' || !value || value.length > 4096 || value === challenge || value.startsWith('enhanced_except_')) throw new Error('TV player challenge unresolved')
        solutions[requests[i].type][challenge] = value
      }
    }
  }
  return {
    signature_timestamp: signatureTimestamp,
    async decipher(url, signatureCipher, cipher) {
      const input = { url, signatureCipher, cipher }
      const { parsed, n, sig, sp } = readFormat(input)
      if (n) {
        if (!Object.hasOwn(solutions.n, n)) throw new Error('TV n challenge unavailable')
        parsed.searchParams.set('n', solutions.n[n])
      }
      if (sig) {
        if (!Object.hasOwn(solutions.sig, sig) || !/^[a-zA-Z0-9_]+$/.test(sp)) throw new Error('TV signature challenge unavailable')
        parsed.searchParams.set(sp, solutions.sig[sig])
      }
      if (parsed.searchParams.get('c') === 'TVHTML5') parsed.searchParams.set('cver', clientVersion)
      if (poToken) parsed.searchParams.set('pot', poToken)
      else parsed.searchParams.delete('pot')
      return parsed.toString()
    }
  }
}
module.exports = { tvPlayerScriptUrl, timestampFromPlayer, createTvPlayer, createDowngradedTvPlayer }
