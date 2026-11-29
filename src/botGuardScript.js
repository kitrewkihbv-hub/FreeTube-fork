import { BotGuardClient } from 'bgutils-js/botguard'
import { buildURL, GOOG_API_KEY } from 'bgutils-js/utils'
import { WebPoMinter } from 'bgutils-js/webpo'

// This script has it's own webpack config, as it gets passed as a string to Electron's evaluateJavaScript function
// in src/main/poTokenGenerator.js

/**
 * Based on: https://github.com/LuanRT/BgUtils/blob/main/examples/node/innertube-challenge-fetcher-example.ts
 * @param {string} videoId
 * @param {import('youtubei.js').Session['context']} context
 * @param {object} initialAttestationData
 * @param {object} ytConfig
 * @param {boolean} forceNewChallenge
 * @param {boolean} mintVisitorFirst
 * @param {object|undefined} tvSession
 */
export default async function (videoId, context, initialAttestationData, ytConfig, forceNewChallenge = false, mintVisitorFirst = false, tvSession = undefined) {
  let poStage = 'attestation'
  try {
    // The isolated Web homepage challenge also has no network access. The
    // main process supplies its paired config and performs GenerateIT, avoiding
    // cross-origin preflight from an opaque data document.
    if (tvSession?.kind === 'web-homepage') {
      if (tvSession.phase === 'snapshot') {
        window.__ftWebProofSignal = undefined
        const bg = tvSession.challenge?.bgChallenge
        if (!bg || typeof bg.program !== 'string' || typeof bg.globalName !== 'string' ||
          typeof tvSession.interpreter !== 'string' || !tvSession.interpreter || !tvSession.config) throw new Error('Invalid Web challenge')
        poStage = 'interpreter-execute'
        window.yt = { config_: tvSession.config }
        // eslint-disable-next-line no-new-func
        new Function(tvSession.interpreter)()
        poStage = 'botguard-create'
        const guard = await BotGuardClient.create({ program: bg.program, globalName: bg.globalName, globalObject: window })
        const signal = []
        poStage = 'botguard-snapshot'
        const snapshot = await guard.snapshot({ webPoSignalOutput: signal }, 10_000)
        if (typeof snapshot !== 'string' || !snapshot || typeof signal[0] !== 'function') throw new Error('Invalid Web challenge snapshot')
        window.__ftWebProofSignal = signal
        return snapshot
      }
      if (tvSession.phase === 'mint') {
        if (typeof tvSession.integrityToken !== 'string' || !tvSession.integrityToken ||
          typeof tvSession.visitor !== 'string' || !tvSession.visitor || !Array.isArray(window.__ftWebProofSignal)) throw new Error('Invalid Web proof configuration')
        poStage = 'webpo-mint'
        const minter = await WebPoMinter.create({ integrityToken: tvSession.integrityToken }, window.__ftWebProofSignal)
        const visitorToken = await minter.mintAsWebsafeString(tvSession.visitor)
        if (typeof visitorToken !== 'string' || !visitorToken) throw new Error('BotGuard returned an empty visitor proof token')
        const token = await minter.mintAsWebsafeString(videoId)
        window.__ftWebProofSignal = undefined
        if (typeof token !== 'string' || !token) throw new Error('BotGuard returned an empty proof token')
        return token
      }
      throw new Error('Invalid Web proof configuration')
    }
    // The TV challenge renderer has no network access. The main process
    // supplies the validated challenge/interpreter and makes GenerateIT after
    // snapshot; the second call mints for the paired living-room ID.
    if (tvSession !== undefined) {
      if (!tvSession || tvSession.kind !== 'tv-session') throw new Error('Invalid TV proof configuration')
      if (tvSession.phase === 'snapshot') {
        window.__ftTvProofSignal = undefined
        const bg = tvSession.challenge?.bgChallenge
        if (!bg || typeof bg.program !== 'string' || typeof bg.globalName !== 'string' ||
          typeof tvSession.interpreter !== 'string' || !tvSession.interpreter) throw new Error('Invalid TV challenge')
        poStage = 'interpreter-execute'
        window.yt = { config_: {} }
        // eslint-disable-next-line no-new-func
        new Function(tvSession.interpreter)()
        poStage = 'botguard-create'
        const guard = await BotGuardClient.create({ program: bg.program, globalName: bg.globalName, globalObject: window })
        const signal = []
        poStage = 'botguard-snapshot'
        const snapshot = await guard.snapshot({ webPoSignalOutput: signal }, 10_000)
        if (typeof snapshot !== 'string' || !snapshot || typeof signal[0] !== 'function') throw new Error('Invalid TV challenge snapshot')
        window.__ftTvProofSignal = signal
        return snapshot
      }
      if (tvSession.phase === 'mint') {
        if (typeof tvSession.integrityToken !== 'string' || !tvSession.integrityToken ||
          typeof tvSession.livingRoomId !== 'string' || !tvSession.livingRoomId || !Array.isArray(window.__ftTvProofSignal)) throw new Error('Invalid TV proof configuration')
        poStage = 'webpo-mint'
        const minter = await WebPoMinter.create({ integrityToken: tvSession.integrityToken }, window.__ftTvProofSignal)
        const token = await minter.mintAsWebsafeString(tvSession.livingRoomId)
        window.__ftTvProofSignal = undefined
        if (typeof token !== 'string' || !token) throw new Error('BotGuard returned an empty proof token')
        return token
      }
      throw new Error('Invalid TV proof configuration')
    }
    const requestKey = 'O43z0dpjhgX20SCx4KAo'

    let challengeData = initialAttestationData.R

    if (!challengeData?.bgChallenge && !forceNewChallenge) {
      throw new Error('Failed to get BotGuard challenge')
    }

    let interpreterUrl = challengeData?.bgChallenge?.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue

    // A locally regenerated visitor ID needs an attestation request with that
    // exact visitor in both the header and body, not the old embedded challenge.
    if (!interpreterUrl || forceNewChallenge) {
      const challengeResponse = await fetch(
        'https://www.youtube.com/youtubei/v1/att/get?prettyPrint=false&alt=json',
        {
          method: 'POST',
          headers: {
            Accept: '*/*',
            'Content-Type': 'application/json',
            'X-Goog-Visitor-Id': context.client.visitorData,
            'X-Youtube-Client-Version': context.client.clientVersion,
            'X-Youtube-Client-Name': '1'
          },
          body: JSON.stringify({
            engagementType: 'ENGAGEMENT_TYPE_UNBOUND',
            eacrToken: initialAttestationData.T,
            context
          }),
        }
      )

      if (!challengeResponse.ok) {
        throw new Error(`BotGuard challenge request failed with status ${challengeResponse.status}`)
      }

      challengeData = await challengeResponse.json()

      if (!challengeData.bgChallenge) {
        throw new Error('Failed to get BotGuard challenge')
      }

      interpreterUrl = challengeData.bgChallenge.interpreterUrl?.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue
    }

    if (typeof interpreterUrl !== 'string' || !interpreterUrl) throw new Error('BotGuard interpreter URL missing')

    if (interpreterUrl.startsWith('//')) {
      interpreterUrl = `https:${interpreterUrl}`
    }

    if (mintVisitorFirst) {
      const interpreter = new URL(interpreterUrl)
      if (interpreter.protocol !== 'https:' || interpreter.hostname !== 'www.google.com' || !interpreter.pathname.startsWith('/js/')) {
        throw new Error('Unexpected interpreter host')
      }
    }
    poStage = 'interpreter-fetch'
    const bgScriptResponse = await fetch(interpreterUrl, mintVisitorFirst ? { credentials: 'omit', redirect: 'error' } : undefined)
    if (!bgScriptResponse.ok) throw new Error(`BotGuard interpreter request failed with status ${bgScriptResponse.status}`)
    const interpreterJavascript = await bgScriptResponse.text()

    if (interpreterJavascript) {
      poStage = 'interpreter-execute'
      window.yt = { config_: ytConfig } // BotGuard reads the EVENT_ID field
      // eslint-disable-next-line no-new-func
      new Function(interpreterJavascript)()
    } else {
      throw new Error('Could not load VM.')
    }

    poStage = 'botguard-create'
    const botGuard = await BotGuardClient.create({
      program: challengeData.bgChallenge.program,
      globalName: challengeData.bgChallenge.globalName,
      globalObject: window
    })

    const webPoSignalOutput = []
    poStage = 'botguard-snapshot'
    const botGuardResponse = await botGuard.snapshot({ webPoSignalOutput }, 10_000)

    poStage = 'integrity-request'
    const integrityTokenResponse = await fetch(buildURL('GenerateIT', true), {
      method: 'POST',
      ...(mintVisitorFirst ? { credentials: 'omit', redirect: 'error' } : {}),
      headers: {
        'content-type': 'application/json+protobuf',
        'x-goog-api-key': GOOG_API_KEY,
        'x-user-agent': 'grpc-web-javascript/0.1',
      },
      body: JSON.stringify([requestKey, botGuardResponse])
    })

    if (!integrityTokenResponse.ok) throw new Error(`BotGuard integrity request failed with status ${integrityTokenResponse.status}`)
    const response = await integrityTokenResponse.json()

    if (typeof response[0] !== 'string') {
      throw new Error('Could not get integrity token')
    }

    poStage = 'webpo-mint'
    const integrityTokenBasedMinter = await WebPoMinter.create({ integrityToken: response[0] }, webPoSignalOutput)

    // SmartTube initializes the visitor-bound mint before any video-bound mint.
    // Keep the two values distinct; this new Web proof is not reused for TV/iOS.
    if (mintVisitorFirst) {
      const visitor = context.client?.visitorData
      if (typeof visitor !== 'string' || !visitor) throw new Error('PO token visitor unavailable')
      const visitorToken = await integrityTokenBasedMinter.mintAsWebsafeString(visitor)
      if (typeof visitorToken !== 'string' || !visitorToken) throw new Error('BotGuard returned an empty visitor proof token')
    }
    const token = await integrityTokenBasedMinter.mintAsWebsafeString(videoId)
    if (typeof token !== 'string' || !token) throw new Error('BotGuard returned an empty proof token')
    return token
  } catch (error) {
    if (error && typeof error === 'object') error.poStage = poStage
    throw error
  }
}
