// SmartTube MediaServiceCore obtains the homepage ytcfg and ytAtN together.
// Parse only data needed for an isolated anonymous Web proof; never log it.
function parseSmartProofHomepage(html, parseLooseJSON) {
  if (typeof html !== 'string' || html.length > 5_000_000) throw new Error('Homepage challenge unavailable')
  const configText = html.match(/ytcfg\.set\((\{.+?\})\);/s)?.[1]
  const attText = html.match(/window\.ytAtN\(\s*(\{[\s\S]*?\})\s*\)/)?.[1]
  if (!configText || !attText) throw new Error('Homepage challenge unavailable')
  const config = JSON.parse(configText)
  const attestation = parseLooseJSON(attText)
  const context = config.INNERTUBE_CONTEXT
  const visitor = context?.client?.visitorData || config.VISITOR_DATA
  if (context?.client?.clientName !== 'WEB' || typeof context?.client?.clientVersion !== 'string' ||
      typeof visitor !== 'string' || !visitor || !attestation?.R?.bgChallenge) throw new Error('Homepage challenge unavailable')
  context.client.visitorData = visitor
  return { config, attestation, context, visitor }
}
module.exports = { parseSmartProofHomepage }
