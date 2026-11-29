// Remote page exceptions may contain URLs, cookies, IDs or signed query strings.
// Keep the stack's complete frame sequence, but only retain safe frame names and
// line/column numbers. Never print the remote error message verbatim.
function formatPoFailure(stage, error) {
  const message = String(error?.message || '')
  let category = 'unexpected error'
  // loadURL errors can include the entire data URL, including the literal
  // "Content-Security-Policy" in its markup. Classify Chromium's navigation
  // code before looking for a CSP execution error in the remaining message.
  if (/\bERR_ABORTED\b/i.test(message)) category = 'navigation aborted'
  else if (/\bERR_BLOCKED_BY_CLIENT\b/i.test(message)) category = 'navigation blocked'
  else if (/\bERR_FAILED\b/i.test(message)) category = 'navigation failed'
  else if (/content security policy|unsafe-eval|refused to evaluate/i.test(message)) category = 'content security policy'
  else if (/timed out/i.test(message)) category = 'timeout'
  else if (/visitor unavailable/i.test(message)) category = 'visitor unavailable'
  else if (/\bERR_(?:INTERNET_DISCONNECTED|CONNECTION_FAILED|NAME_NOT_RESOLVED)\b/i.test(message)) category = 'network error'
  else if (/redirected/i.test(message)) category = 'unexpected redirect'
  else if (/empty proof token/i.test(message)) category = 'empty proof token'
  else if (/failed to fetch|network|net::/i.test(message)) category = 'network error'
  else if (/status\s+\d{3}/i.test(message)) category = `HTTP ${message.match(/status\s+(\d{3})/i)[1]}`
  else if (/challenge/i.test(message)) category = 'challenge error'
  const stack = String(error?.stack || '').slice(0, 16000).split('\n').slice(1, 60).map(line => {
    const frame = line.match(/^\s*at\s+(?:(\w[\w.$<>]*)\s+\()?[^\s()]*:(\d+):(\d+)\)?\s*$/)
    return frame ? `    at <redacted> (location redacted:${frame[2]}:${frame[3]})` : '    at <redacted>'
  }).join('\n')
  const knownStages = ['attestation', 'interpreter-fetch', 'interpreter-execute', 'botguard-create', 'botguard-snapshot', 'integrity-request', 'webpo-mint']
  const detail = knownStages.includes(error?.poStage) ? `; step=${error.poStage}` : ''
  return `[PO-Token] stage=${stage}${detail}; category=${category}${stack ? `\n${stack}` : ''}`
}
module.exports = { formatPoFailure }
