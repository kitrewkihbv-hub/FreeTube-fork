// Offline macOS smoke of the actual proof orchestration and sandboxed window.
// A synthetic challenge and proof script are used: no YouTube or account data.
const { app, session } = require('electron')
const { writeFileSync } = require('node:fs')
const path = require('node:path')
const { generatePoToken } = require('../src/main/poTokenGenerator.js')
const timer = setTimeout(() => { console.error('Proof window smoke timed out'); app.exit(1) }, 30000)
app.whenReady().then(async () => {
  const synthetic = `async function x(video,context,att,config,force,visitorFirst){if(video!=="abcdefghijk"||context.client.visitorData!=="smoke-visitor"||att.R.bgChallenge.program!=="smoke-program"||config.EVENT_ID!=="smoke-event"||force!==false||visitorFirst!==true)throw Error("bad binding");return "smoke-proof"};export{x as default};`
  writeFileSync(path.join(__dirname, 'botGuardScript.js'), synthetic)
  const config = { EVENT_ID: 'smoke-event', INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: 'smoke-version', visitorData: 'smoke-visitor' } } }
  const att = { R: { bgChallenge: { program: 'smoke-program' } } }
  const html = `ytcfg.set(${JSON.stringify(config)});window.ytAtN(${JSON.stringify(att)})`
  const isolated = session.fromPartition('potoken', { cache: false })
  isolated.fetch = async (url, opts) => {
    if (url !== 'https://www.youtube.com/' || opts.credentials !== 'omit' || opts.redirect !== 'error') throw Error('bad homepage request')
    return { ok: true, text: async () => html }
  }
  const result = await generatePoToken('abcdefghijk', JSON.stringify({ client: { visitorData: 'old-visitor' } }), '{}', '{}')
  if (result.source !== 'smarttube-homepage' || result.poToken !== 'smoke-proof' || result.visitorData !== 'smoke-visitor' || result.webClient.clientVersion !== 'smoke-version') throw Error('proof binding mismatch')
  console.log('Actual Electron isolated proof window and homepage pairing smoke passed (synthetic data; no YouTube playback).')
  clearTimeout(timer)
  app.exit(0)
}).catch(error => { console.error('Actual Electron proof window smoke failed:', error.message); clearTimeout(timer); app.exit(1) })
