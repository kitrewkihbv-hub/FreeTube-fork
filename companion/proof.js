import { BotGuardClient } from 'bgutils-js/botguard'
import { WebPoMinter } from 'bgutils-js/webpo'
import { buildURL, GOOG_API_KEY } from 'bgutils-js/utils'

// Runs only in an isolated, sandboxed, disposable Electron renderer. It never
// has Node, a preload, account storage, or an IPC bridge.
window.generateCompanionProof = async (videoId, visitor, attestation, config) => {
  const challenge = attestation?.R?.bgChallenge
  if (!challenge?.program || !challenge?.globalName) throw new Error('Homepage challenge unavailable')
  let interpreter = challenge.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue
  if (typeof interpreter !== 'string') throw new Error('Interpreter unavailable')
  if (interpreter.startsWith('//')) interpreter = 'https:' + interpreter
  const url = new URL(interpreter)
  if (url.protocol !== 'https:' || url.hostname !== 'www.google.com' || !url.pathname.startsWith('/js/')) throw new Error('Unexpected interpreter host')
  const response = await fetch(url.href, { credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('Interpreter request failed')
  const js = await response.text()
  window.yt = { config_: config }
  // This code executes only inside the isolated renderer, never in Node.
  // eslint-disable-next-line no-new-func
  new Function(js)()
  const guard = await BotGuardClient.create({ program: challenge.program, globalName: challenge.globalName, globalObject: window })
  const signals = []
  const snapshot = await guard.snapshot({ webPoSignalOutput: signals }, 10000)
  const integrity = await fetch(buildURL('GenerateIT', true), {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { 'content-type': 'application/json+protobuf', 'x-goog-api-key': GOOG_API_KEY, 'x-user-agent': 'grpc-web-javascript/0.1' },
    body: JSON.stringify(['O43z0dpjhgX20SCx4KAo', snapshot])
  })
  if (!integrity.ok) throw new Error('Integrity request failed')
  const json = await integrity.json()
  const minter = await WebPoMinter.create({ integrityToken: json[0] }, signals)
  // SmartTube initializes the visitor-bound token before the per-video token.
  const streamingProof = await minter.mintAsWebsafeString(visitor)
  const playerProof = await minter.mintAsWebsafeString(videoId)
  if (!streamingProof || !playerProof) throw new Error('Empty proof')
  return { visitor, streamingProof, playerProof }
}
