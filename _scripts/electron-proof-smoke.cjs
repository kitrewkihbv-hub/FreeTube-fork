// Offline macOS smoke of the actual proof orchestration and sandboxed window.
// A synthetic challenge and proof script are used: no YouTube or account data.
const { app, session } = require('electron')
const { writeFileSync } = require('node:fs')
const path = require('node:path')
const { generatePoToken, generateTvPoToken } = require('../src/main/poTokenGenerator.js')
const { TV_PROOF_USER_AGENT } = require('../src/main/tvProofOrigin.cjs')
const timer = setTimeout(() => { console.error('Proof window smoke timed out'); app.exit(1) }, 60000)
// Unlike MacTube, this standalone test has no main window. Keep the process
// alive between transient challenge windows; the test explicitly exits below.
app.on('window-all-closed', () => {})
// Synthetic data only: expose a fixed Chromium navigation code, never a URL.
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    console.log(`Proof smoke lifecycle: start; in-place=${inPlace === true}; main=${mainFrame === true}`)
  })
  contents.on('will-navigate', () => console.log('Proof smoke lifecycle: will-navigate'))
  contents.on('did-finish-load', () => console.log('Proof smoke lifecycle: finish'))
  contents.on('render-process-gone', (_event, details) => {
    const reasons = ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']
    console.error(`Proof smoke lifecycle: process-gone; reason=${reasons.includes(details.reason) ? details.reason : 'other'}`)
  })
  for (const event of ['did-fail-load', 'did-fail-provisional-load']) {
    contents.on(event, (_event, code, description, _url, mainFrame) => {
      const safeDescription = /^ERR_[A-Z0-9_]+$/.test(description) ? description : 'other'
      console.error(`Proof smoke navigation: code=${Number.isInteger(code) ? code : 0}; description=${safeDescription}; main=${mainFrame === true}`)
    })
  }
})
app.whenReady().then(async () => {
  const synthetic = `async function x(video,context,att,config,force,visitorFirst,proof){
    if(location.origin!=="https://www.youtube.com"||document.cookie)throw Error("bad origin or isolation");
    let reached=false;try{await fetch("https://www.youtube.com/blocked");reached=true}catch{}if(reached)throw Error("proof window network not blocked");
    if(proof.kind==="tv-session"){
      if(navigator.userAgent!==${JSON.stringify(TV_PROOF_USER_AGENT)})throw Error("bad TV user agent");
      if(proof.phase==="snapshot"){if(proof.challenge.bgChallenge.program!=="tv-program"||proof.interpreter!=="synthetic interpreter")throw Error("bad TV challenge");window.tvSnapshot=true;return "snapshot"}
      if(proof.phase==="mint"&&window.tvSnapshot&&proof.integrityToken==="integrity"&&proof.livingRoomId==="living=")return "tv-proof";
    }
    if(proof.kind==="web-homepage"){
      if(proof.phase==="snapshot"&&proof.challenge.bgChallenge.program==="smoke-program"&&proof.config.EVENT_ID==="smoke-event"&&proof.interpreter==="synthetic interpreter"){window.webSnapshot=true;return "web-snapshot"}
      if(proof.phase==="mint"&&window.webSnapshot&&proof.integrityToken==="integrity"&&proof.visitor==="smoke-visitor"&&video==="abcdefghijk")return "smoke-proof";
    }
    throw Error("bad proof binding")
  };export{x as default};`
  writeFileSync(path.join(__dirname, 'botGuardScript.js'), synthetic)
  const config = { EVENT_ID: 'smoke-event', INNERTUBE_CONTEXT: { client: { clientName: 'WEB', clientVersion: 'smoke-version', visitorData: 'smoke-visitor' } } }
  const att = { R: { bgChallenge: { program: 'smoke-program', globalName: 'guard', interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: '//www.google.com/js/test' } } } }
  const html = `ytcfg.set(${JSON.stringify(config)});window.ytAtN(${JSON.stringify(att)})`
  const isolated = session.fromPartition('potoken', { cache: false })
  // Report fixed request-filter decisions only. All URLs here are synthetic;
  // never print URL text, headers, tokens or challenge data.
  const registerFilter = isolated.webRequest.onBeforeRequest.bind(isolated.webRequest)
  isolated.webRequest.onBeforeRequest = (filter, listener) => registerFilter(filter, (details, callback) => {
    listener(details, result => {
      if (details.resourceType === 'mainFrame') {
        console.log(`Proof smoke filter: data=${details.url.startsWith('data:text/html,')}; blocked=${result.cancel === true}`)
      }
      callback(result)
    })
  })
  const tvConfig = JSON.stringify({ challengeRequestKey: 'tv-key', WEB_PLAYER_CONTEXT_CONFIG_ID_LIVING_ROOM_WATCH: { jsUrl: '/s/player/hash/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js' } })
  const tvPage = JSON.stringify({ visitorData: 'tv-visitor', LIVING_ROOM_PO_TOKEN_ID: 'living=' })
  const tvChallenge = JSON.stringify({ bgChallenge: { program: 'tv-program', globalName: 'guard', interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: '//www.google.com/js/test' } } })
  let invalidPrimary = false
  let usedAlternate = false
  isolated.fetch = async (url, opts) => {
    if (opts.credentials !== 'omit' || opts.redirect !== 'error') throw Error('bad anonymous request')
    let text
    if (url === 'https://www.youtube.com/') text = html
    else if (url.startsWith('https://www.youtube.com/tv_config?')) text = tvConfig
    else if (url === 'https://www.youtube.com/tv') text = tvPage
    else if (url.startsWith('https://www.youtube.com/youtubei/v1/att/get?')) text = tvChallenge
    else if (url === 'https://www.google.com/js/test') text = 'synthetic interpreter'
    else if (url === 'https://www.youtube.com/api/jnn/v1/GenerateIT' || url === 'https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT') {
      if (opts.body !== '["tv-key","snapshot"]' && opts.body !== '["O43z0dpjhgX20SCx4KAo","web-snapshot"]') throw Error('bad integrity binding')
      if (url.startsWith('https://jnn-pa.googleapis.com/')) usedAlternate = true
      text = invalidPrimary && !usedAlternate ? '[null]' : '["integrity"]'
    } else throw Error('unexpected synthetic request')
    return { ok: true, text: async () => text }
  }
  const order = process.env.PROOF_SMOKE_ORDER || 'tv-first'
  if (!['tv-first', 'web-first'].includes(order)) throw Error('Invalid proof smoke order')
  const runTv = async () => {
    const tvResult = await generateTvPoToken()
    if (tvResult.kind !== 'tv-session' || tvResult.poToken !== 'tv-proof' || tvResult.visitorData !== 'tv-visitor' || tvResult.livingRoomId !== 'living=') throw Error('TV proof binding mismatch')
    console.log('Proof smoke checkpoint: tv primary complete')
  }
  const runWeb = async () => {
    const result = await generatePoToken('abcdefghijk', JSON.stringify({ client: { visitorData: 'old-visitor' } }), '{}', '{}')
    if (result.source !== 'smarttube-homepage' || result.poToken !== 'smoke-proof' || result.visitorData !== 'smoke-visitor' || result.webClient.clientVersion !== 'smoke-version') throw Error('proof binding mismatch')
    console.log('Proof smoke checkpoint: web complete')
  }
  console.log(`Proof smoke order: ${order}`)
  if (order === 'web-first') { await runWeb(); await runTv() } else { await runTv(); await runWeb() }
  invalidPrimary = true
  const retryResult = await generateTvPoToken()
  if (!usedAlternate || retryResult.poToken !== 'tv-proof' || retryResult.visitorData !== 'tv-visitor' || retryResult.livingRoomId !== 'living=') throw Error('TV integrity fallback mismatch')
  console.log('Actual Electron isolated Web and TV proof windows passed (synthetic data; no YouTube playback).')
  clearTimeout(timer)
  app.exit(0)
}).catch(error => { console.error('Actual Electron proof window smoke failed:', error.message); clearTimeout(timer); app.exit(1) })
