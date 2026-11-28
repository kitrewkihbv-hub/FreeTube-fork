// Offline tests for the separate MacTube Backup prototype. No YouTube traffic.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { CLIENTS, videoId, cdnUrl, directFormat, quality, sanitizeSearch, selectPlayable } = require('../companion/backend.cjs')
const id = 'IM5NlocZ-3o'
const url = 'https://r1.googlevideo.com/videoplayback?n=example'
const good = (isAudio, extra = {}) => ({ url, has_audio: isAudio, has_video: !isAudio, init_range: {}, index_range: {}, bitrate: 100, height: isAudio ? undefined : 720, ...extra })
const info = formats => ({ basic_info: { id, title: 'Test', author: 'Author' }, playability_status: { status: 'OK' }, streaming_data: { adaptive_formats: formats, formats: [] } })
async function testSelection() {
  for (const input of [id, `https://youtu.be/${id}`, `https://www.youtube.com/watch?v=${id}`, `https://www.youtube.com/shorts/${id}`]) assert.equal(videoId(input), id)
  for (const input of ['https://youtube.com.evil.test/watch?v=' + id, 'http://youtube.com/watch?v=' + id, 'https://user@youtu.be/' + id, 'wrong']) assert.equal(videoId(input), null)
  for (const bad of ['https://googlevideo.com.evil.test/videoplayback', 'https://user@r1.googlevideo.com/videoplayback', 'http://r1.googlevideo.com/videoplayback', 'https://r1.googlevideo.com/videoplayback?sabr=1']) assert.equal(cdnUrl(bad), false)
  assert.ok(directFormat({ signature_cipher: new URLSearchParams({ url, s: 'sig' }).toString() }))
  assert.equal(directFormat(good(true, { is_type_otf: true })), false)
  assert.equal(directFormat(good(true, { drm_families: ['WIDEVINE'] })), false)
  assert.equal(quality(info([good(true), good(false)])), 2)
  assert.equal(quality(info([good(true)])), 0)
  assert.equal(quality({ ...info([good(true), good(false)]), basic_info: { id, is_live: true } }), 0)
  assert.equal(quality({ playability_status: { status: 'OK' }, streaming_data: { formats: [{ url, has_audio: true, has_video: true }] } }), 1)
  assert.equal(quality({ ...info([good(true), good(false)]), playability_status: { status: 'LOGIN_REQUIRED' } }), 0)
  const calls = [], progress = []
  const result = await selectPlayable({ id, getInfo: async client => { calls.push(client); if (client === 'TV') throw Error('fail'); return { info: info(client === 'WEB' ? [good(true), good(false)] : []), session: {} } }, makeMedia: async (_i, _s, rank) => ({ type: 'dash', manifest: 'test', rank }), notify: x => progress.push(x) })
  assert.deepEqual(calls, ['TV', 'WEB']); assert.deepEqual(progress, calls); assert.equal(result.client, 'WEB'); assert.equal(result.next, 2); assert.equal(result.rank, 2)
  let count = 0
  await assert.rejects(selectPlayable({ id, getInfo: async () => { count++; return { info: info([]) } }, makeMedia: () => { throw Error('should not run') } }), /No supported/)
  assert.equal(count, CLIENTS.length, 'finite number of attempts')
  await assert.rejects(selectPlayable({ id: 'wrong', getInfo() {}, makeMedia() {} }), /valid YouTube/)
  await assert.rejects(selectPlayable({ id, start: CLIENTS.length, getInfo() {}, makeMedia() {} }), /No more/)
  const sanitized = sanitizeSearch([{ type: 'Video', video_id: id, title: { text: '<img onerror=alert(1)>' }, author: { name: 'A' }, thumbnails: [{ url: 'https://evil.test' }] }, { type: 'Video', video_id: 'bad' }])
  assert.equal(sanitized.length, 1); assert.equal(sanitized[0].thumbnail, `https://i.ytimg.com/vi/${id}/mqdefault.jpg`)
}
async function testProof() {
  let source = fs.readFileSync('companion/proof.js', 'utf8').replace(/^import .*$/gm, '')
  const calls = [], win = {}
  const ctx = vm.createContext({ window: win, URL, console, BotGuardClient: { create: async () => ({ snapshot: async ({ webPoSignalOutput }) => { webPoSignalOutput.push('signal'); return 'snapshot' } }) }, WebPoMinter: { create: async (_, signal) => { assert.equal(signal[0], 'signal'); return { mintAsWebsafeString: async value => { calls.push(value); return `proof-${value}` } } } }, buildURL: () => 'https://www.youtube.com/api/jnn/v1/GenerateIT', GOOG_API_KEY: 'test', fetch: async u => u.includes('/js/') ? { ok: true, text: async () => 'window.interpreterLoaded = true' } : { ok: true, json: async () => ['integrity'] } })
  vm.runInContext(source, ctx)
  const att = { R: { bgChallenge: { globalName: 'bg', program: 'program', interpreterUrl: { privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: 'https://www.google.com/js/test' } } } }
  const pair = await win.generateCompanionProof(id, 'visitor', att, { EVENT_ID: 'event' })
  assert.equal(pair.visitor, 'visitor'); assert.equal(pair.playerProof, `proof-${id}`); assert.equal(pair.streamingProof, 'proof-visitor'); assert.deepEqual(calls, ['visitor', id]); assert.equal(win.interpreterLoaded, true)
  att.R.bgChallenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue = 'https://www.google.com.evil.test/js/test'
  await assert.rejects(win.generateCompanionProof(id, 'visitor', att, {}), /Unexpected interpreter host/)
}
async function testRealSerializedClient() {
  const { Innertube, Player, ClientType, Constants } = await import('youtubei.js')
  const source = fs.readFileSync('companion/main.js', 'utf8')
  const start = source.indexOf('const config = {'), end = source.indexOf('\nasync function makeMedia', start)
  assert.ok(start >= 0 && end > start)
  const requests = []
  const apiFetch = signal => async (_request, init) => {
    assert.equal(signal.aborted, false)
    requests.push({ headers: init.headers, body: JSON.parse(init.body) })
    return new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id, title: 'Test', lengthSeconds: '1' }, streamingData: { formats: [], adaptiveFormats: [] } }), { status: 200 })
  }
  const ctx = vm.createContext({ ClientType, Constants, Innertube, Player, apiFetch, getWebProof: async () => ({ visitor: 'matching-visitor', playerProof: 'content-proof', streamingProof: 'session-proof' }), deadline: async (fn, _ms, parent) => fn(parent), console })
  vm.runInContext(source.slice(start, end), ctx)
  const base = { player_id: 'p', signature_timestamp: 42, data: undefined }
  const signal = new AbortController().signal
  const web = await ctx.clientInfo('WEB', id, base, signal)
  await ctx.clientInfo('IOS', id, base, signal)
  assert.equal(web.session.player.po_token, 'content-proof', 'matching SmartTube content-bound direct URL selection')
  assert.equal(requests[0].body.context.client.clientName, 'WEB')
  assert.equal(requests[0].body.context.client.visitorData, 'matching-visitor')
  assert.equal(requests[0].headers.get('x-goog-visitor-id'), 'matching-visitor')
  assert.equal(requests[0].body.serviceIntegrityDimensions.poToken, 'content-proof')
  assert.equal(requests[0].headers.get('authorization'), null)
  assert.equal(requests[1].body.context.client.clientName, 'iOS')
  assert.equal(requests[1].headers.get('authorization'), null)
  assert.equal(requests[1].body.serviceIntegrityDimensions, undefined)
}
async function testMakeMedia() {
  const source = fs.readFileSync('companion/main.js', 'utf8')
  const start = source.indexOf('async function makeMedia'), end = source.indexOf('\nasync function handleSearch', start)
  assert.ok(start >= 0 && end > start)
  const ctx = vm.createContext({ directFormat, cdnUrl })
  vm.runInContext(source.slice(start, end), ctx)
  const a = good(true), v = good(false), evil = good(false, { url: 'https://evil.test/v' })
  const record = info([a, v, evil]); record.toDash = async opts => {
    assert.equal(opts.format_filter(a), false); assert.equal(opts.format_filter(v), false); assert.equal(opts.format_filter(evil), true)
    assert.equal(opts.url_transformer(new URL(url)).toString(), url)
    assert.throws(() => opts.url_transformer(new URL('https://evil.test')), /Untrusted/)
    return '<MPD/>'
  }
  assert.equal((await ctx.makeMedia(record, {}, 2)).manifest, '<MPD/>')
  const progressive = { has_audio: true, has_video: true, url, decipher: async () => url }
  assert.equal((await ctx.makeMedia({ streaming_data: { formats: [progressive] } }, { player: {} }, 1)).url, url)
  progressive.decipher = async () => 'https://evil.test/signed'
  await assert.rejects(ctx.makeMedia({ streaming_data: { formats: [progressive] } }, { player: {} }, 1), /Untrusted/)
}
async function testRealDash() {
  const { Innertube, ClientType } = await import('youtubei.js')
  const raw = [
    { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', audioQuality: 'AUDIO_QUALITY_MEDIUM', audioSampleRate: '44100', bitrate: 128000, url, initRange: { start: '0', end: '99' }, indexRange: { start: '100', end: '199' }, lastModified: '1700000000000000', approxDurationMs: '60000' },
    { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, qualityLabel: '1080p', bitrate: 1000000, url, initRange: { start: '0', end: '99' }, indexRange: { start: '100', end: '199' }, lastModified: '1700000000000000', approxDurationMs: '60000' },
  ]
  const yt = await Innertube.create({ client_type: ClientType.IOS, generate_session_locally: true, retrieve_innertube_config: false, enable_session_cache: false, retrieve_player: false, fetch: async () => new Response(JSON.stringify({ playabilityStatus: { status: 'OK' }, videoDetails: { videoId: id, title: 'Test', lengthSeconds: '60' }, streamingData: { formats: [], adaptiveFormats: raw } })) })
  yt.session.player = { signature_timestamp: 42, decipher: async (u, signatureCipher) => u || new URLSearchParams(signatureCipher).get('url') }
  const parsed = await yt.getBasicInfo(id, { client: 'IOS' })
  assert.equal(quality(parsed), 2)
  const source = fs.readFileSync('companion/main.js', 'utf8'); const a = source.indexOf('async function makeMedia'), b = source.indexOf('\nasync function handleSearch', a)
  const ctx = vm.createContext({ directFormat, cdnUrl }); vm.runInContext(source.slice(a, b), ctx)
  const result = await ctx.makeMedia(parsed, yt.session, 2)
  assert.match(result.manifest, /<MPD/); assert.match(result.manifest, /r1\.googlevideo\.com/)
  assert.match(result.manifest, /audio\/mp4/); assert.match(result.manifest, /video\/mp4/)
}
async function testRendererTimeoutAndCancellation() {
  const source = fs.readFileSync('companion/renderer.js', 'utf8')
  const elements = new Map()
  function element() { return { hidden: false, disabled: false, textContent: '', value: '', paused: true, currentTime: 0, addEventListener() {}, removeAttribute() {}, load() {}, replaceChildren() {}, scrollIntoView() {}, append() {}, play: async () => {} } }
  const document = { getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) }, createElement: () => element() }
  let timers = [], cancelled = 0
  const ctx = vm.createContext({ document, window: { backup: { cancel: () => cancelled++, onProgress() {}, search: async () => ({ items: [] }), resolve: async () => ({ error: 'failed' }) } }, setTimeout: fn => { timers.push(fn); return timers.length }, clearTimeout() {}, URL, Blob })
  vm.runInContext(source, ctx)
  const old = ctx.requestWithTimeout(new Promise(() => {}), 10, 0)
  vm.runInContext('generation = 1', ctx)
  timers.shift()()
  assert.match((await old).error, /timed out/); assert.equal(cancelled, 0, 'stale timeout cannot cancel newer request')
  const current = ctx.requestWithTimeout(new Promise(() => {}), 10, 1)
  timers.shift()()
  assert.match((await current).error, /timed out/); assert.equal(cancelled, 1)
  assert.match((await ctx.requestWithTimeout(Promise.reject(Error('secret')), 10, 1)).error, /failed/)
}
;(async () => { await testSelection(); await testProof(); await testRealSerializedClient(); await testMakeMedia(); await testRealDash(); await testRendererTimeoutAndCancellation(); console.log('Standalone companion selection, proof bindings, Web/iOS wire and DASH checks passed') })().catch(error => { console.error(error); process.exitCode = 1 })
