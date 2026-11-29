const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { createTvPlayer, tvPlayerScriptUrl, timestampFromPlayer } = require('../src/renderer/helpers/player/tvPlayback.cjs')
const { SMART_TV_VERSION } = require('../src/main/smartTvIdentity.cjs')
const directory = 'src/renderer/helpers/player/tv-solver/'
const solverSource = ['meriyah-6.1.4.min.txt', 'astring-1.9.0.min.txt', 'yt.solver.core.txt'].map(name => fs.readFileSync(directory + name, 'utf8')).join('\n')
// This synthetic TCL-shaped player exercises the real vendored upstream solver.
const source = `(function(){function Box(url,s,sig){this.v={};if(sig)this.v.s=sig} Box.prototype.set=function(k,v){this.v[k]=v}; Box.prototype.get=function(k){return this.v[k]}; Box.prototype.transform=function(){this.v.n=this.v.n.split('').reverse().join('')}; function Factory(url,s,sig){var box=new Box(url,s,sig);box.set("alr","yes");return box} var cfg={signatureTimestamp:12345001}; }).call(this);`
const fmt = audio => ({ itag: audio ? 140 : 137, mimeType: audio ? 'audio/mp4; codecs="mp4a.40.2"' : 'video/mp4; codecs="avc1.4d401f"', bitrate: 1000, approxDurationMs: '120000', lastModified: '123456', initRange: { start: '0', end: '100' }, indexRange: { start: '101', end: '200' }, url: 'https://r1.googlevideo.com/videoplayback?n=abcdef&c=TVHTML5&cver=old', ...(audio ? { audioQuality: 'AUDIO_QUALITY_MEDIUM', audioSampleRate: '44100', audioChannels: 2 } : { qualityLabel: '1080p', width: 100, height: 100, fps: 30 }) })
const data = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'abcdefghijk', title: 'test', lengthSeconds: '120', isLive: false }, streamingData: { expiresInSeconds: '100', adaptiveFormats: [fmt(true), fmt(false)] } }
const proof = { kind: 'tv-session', poToken: 'test-tv-proof' }
const solve = input => vm.runInNewContext(`${solverSource}\nJSON.stringify(jsc(${JSON.stringify(input)}))`, { URL }, { timeout: 10000 })
;(async () => {
  assert.equal(tvPlayerScriptUrl('https://www.youtube.com/s/player/hash/tv-player-ias.vflset/tv-player-ias.js'), 'https://www.youtube.com/s/player/hash/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js')
  assert.throws(() => tvPlayerScriptUrl('https://www.youtube.com.evil.example/s/player/hash/tv-player-es6-tcl.vflset/tv-player-es6-tcl.js'), /Untrusted/)
  assert.equal(timestampFromPlayer(source), 12345001)
  assert.throws(() => timestampFromPlayer('no timestamp'), /timestamp/)
  // A real iframe's location is a browser navigation setter, unlike a plain
  // Node VM global. The solver must not assign it or reload its own frame.
  const browserGlobal = { URL, document: {} }
  Object.defineProperty(browserGlobal, 'location', { get: () => ({ href: 'data:text/html,frame' }), set: () => { throw new Error('frame navigation attempted') } })
  browserGlobal.window = browserGlobal
  const browserContext = vm.createContext(browserGlobal)
  vm.runInContext(solverSource, browserContext)
  const browserResult = browserContext.jsc({ type: 'player', player: source, requests: [{ type: 'n', challenges: ['abcdef'] }] })
  assert.equal(browserResult.responses[0].data.abcdef, 'fedcba')
  const player = await createTvPlayer({ source, response: data, proof, clientVersion: SMART_TV_VERSION, solve: input => JSON.parse(solve(input)) })
  const url = new URL(await player.decipher(data.streamingData.adaptiveFormats[0].url))
  assert.equal(url.searchParams.get('n'), 'fedcba'); assert.equal(url.searchParams.get('pot'), proof.poToken); assert.equal(url.searchParams.get('cver'), SMART_TV_VERSION)
  await assert.rejects(player.decipher('https://evil.example/videoplayback?n=abcdef'), /Untrusted/)
  await assert.rejects(player.decipher('https://r1.googlevideo.com/videoplayback?n=unknown'), /unavailable/)
  await assert.rejects(createTvPlayer({ source, response: data, proof: { kind: 'web-content', poToken: 'token' }, clientVersion: SMART_TV_VERSION, solve }), /Invalid TV/)
  await assert.rejects(createTvPlayer({ source, response: data, proof, clientVersion: SMART_TV_VERSION, solve: async () => ({ type: 'error' }) }), /solver failed/)
  const { Session, ClientType, YT } = await import('youtubei.js')
  const session = await Session.create({ client_type: ClientType.WEB, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false })
  session.player = player
  const info = new YT.VideoInfo([{ data }, { data: {} }], session.actions, 'cpn')
  const manifest = await info.toDash()
  assert.match(manifest, /n=fedcba/); assert.match(manifest, /pot=test-tv-proof/); assert.match(manifest, new RegExp(`cver=${SMART_TV_VERSION.replaceAll('.', '\\.')}`))
  console.log('Synthetic TCL-shaped solver and actual youtubei DASH pairing tests passed')
})().catch(error => { console.error(error); process.exitCode = 1 })
