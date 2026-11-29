// Anonymous, fixed-endpoint TV player discovery. This session is separate from
// both the account session and the proof window, so proof failure cannot block
// discovery. It is reused rather than creating unbounded Electron sessions.
const { downgradedTvPlayerUrl } = require('../renderer/helpers/player/downgradedTvPlayer.cjs')
const { SMART_TV_USER_AGENT } = require('./smartTvIdentity.cjs')

function createTvPlayerDiscovery(getSession, { proxyTimeoutMs = 6000, requestTimeoutMs = 10000 } = {}) {
  let queue = Promise.resolve()
  let unsafe = false
  return function discover(proxyUrl) {
    const task = queue.then(async () => {
      if (unsafe) throw new Error('TV discovery session unavailable')
      const isolated = getSession()
      let proxyTimer
      try {
        await Promise.race([
          isolated.setProxy(proxyUrl ? { proxyRules: proxyUrl } : { mode: 'system' }),
          new Promise((resolve, reject) => { proxyTimer = setTimeout(() => { unsafe = true; reject(new Error('TV discovery proxy timed out')) }, proxyTimeoutMs) })
        ])
      } finally { clearTimeout(proxyTimer) }
      const abort = new AbortController()
      let timer
      const request = async () => {
        const response = await isolated.fetch('https://www.youtube.com/tv', {
          credentials: 'omit', redirect: 'error', signal: abort.signal,
          // Upstream AppServiceCore discovers /tv using APP_USER_AGENT (the
          // primary TV UA), then the downgraded extractor removes -tcl.
          headers: { 'User-Agent': SMART_TV_USER_AGENT, 'Accept-Language': 'en-US' }
        })
        if (!response.ok || !response.body) throw new Error('TV player discovery unavailable')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let text = '', bytes = 0
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > 5_000_000) { abort.abort(); throw new Error('TV player discovery unavailable') }
          text += decoder.decode(value, { stream: true })
        }
        text += decoder.decode()
        return downgradedTvPlayerUrl(text)
      }
      try {
        return await Promise.race([
          request(),
          new Promise((resolve, reject) => { timer = setTimeout(() => { unsafe = true; abort.abort(); reject(new Error('TV discovery timed out')) }, requestTimeoutMs) })
        ])
      } finally { clearTimeout(timer); abort.abort() }
    })
    // A failed discovery must not poison subsequent attempts.
    queue = task.catch(() => {})
    return task.catch(() => { throw new Error('TV player discovery unavailable') })
  }
}
module.exports = { createTvPlayerDiscovery }
