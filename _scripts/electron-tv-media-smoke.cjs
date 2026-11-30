// Real Electron/Shaka playback of fabricated media, entirely offline. The
// HTTPS protocol stub serves only local fixtures; it cannot reach YouTube.
// This is not live YouTube playback or a test of the complete watch view.
const { app, BrowserWindow, session } = require('electron')
const { createServer } = require('node:http')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { createDowngradedTvPlayer } = require('../src/renderer/helpers/player/tvPlayback.cjs')
const { nativeMediaStatusDiagnostic } = require('../src/main/playbackDiagnosticFilter.cjs')
const fixtureDir = path.join(__dirname, '../tests/fixtures/synthetic-playback')
const videoBytes = readFileSync(path.join(fixtureDir, 'video.mp4'))
const audioBytes = readFileSync(path.join(fixtureDir, 'audio.mp4'))
const shaka = readFileSync(require.resolve('shaka-player/dist/shaka-player.compiled.js'))
let server, browser
const watchdog = setTimeout(() => { console.error('Media smoke timed out'); app.exit(1) }, 90000)
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const { YT, Session, ClientType } = await import('youtubei.js')
  const fmt = audio => ({
    itag: audio ? 140 : 137, mimeType: audio ? 'audio/mp4; codecs="mp4a.40.2"' : 'video/mp4; codecs="avc1.42d00b"', bitrate: audio ? 24000 : 60000,
    approxDurationMs: '30000', lastModified: '123456', initRange: { start: '0', end: audio ? '727' : '790' }, indexRange: { start: audio ? '728' : '791', end: audio ? '947' : '1010' },
    url: `https://r1.googlevideo.com/videoplayback?track=${audio ? 'audio' : 'video'}&c=TVHTML5`,
    ...(audio ? { audioQuality: 'AUDIO_QUALITY_MEDIUM', audioSampleRate: '44100', audioChannels: 1 } : { qualityLabel: '144p', width: 160, height: 90, fps: 8 })
  })
  const data = { playabilityStatus: { status: 'OK' }, videoDetails: { videoId: 'abcdefghijk', title: 'Synthetic test', lengthSeconds: '30' }, streamingData: { expiresInSeconds: '100', adaptiveFormats: [fmt(true), fmt(false)] } }
  const tube = await Session.create({ client_type: ClientType.WEB, retrieve_player: false, retrieve_innertube_config: false, generate_session_locally: true, enable_session_cache: false })
  tube.player = await createDowngradedTvPlayer({ source: 'var cfg={signatureTimestamp:20522}', response: data, solve: () => { throw Error('No challenge expected') } })
  const manifest = await new YT.VideoInfo([{ data }, { data: {} }], tube.actions, 'cpn').toDash()
  if (!manifest.includes('cver=5.20260901')) throw Error('Synthetic manifest client mismatch')
  const isolated = session.fromPartition('tv-media-smoke', { cache: false })
  let nativeRejectionStatus = null
  // Exercise Electron's native-media completion event with a local 403. The
  // substituted CDN URL is synthetic; no YouTube request is made.
  isolated.webRequest.onCompleted({ urls: ['http://127.0.0.1/*'], types: ['media'] }, details => {
    if (new URL(details.url).pathname === '/rejected.mp4') {
      nativeRejectionStatus = nativeMediaStatusDiagnostic({ ...details, url: 'https://r1.googlevideo.com/videoplayback?secret=synthetic' })
    }
  })
  let rejectNextSegment = false, rejected = 0, rangeRequests = 0, wrongRequests = 0
  isolated.protocol.handle('https', request => {
    const url = new URL(request.url)
    if (url.hostname !== 'r1.googlevideo.com' || url.pathname !== '/videoplayback' || request.method !== 'GET') { wrongRequests++; return new Response('', { status: 403 }) }
    if (rejectNextSegment) { rejectNextSegment = false; rejected++; return new Response('', { status: 403, headers: { 'Access-Control-Allow-Origin': '*' } }) }
    const data = url.searchParams.get('track') === 'audio' ? audioBytes : url.searchParams.get('track') === 'video' ? videoBytes : null
    const range = request.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/)
    if (!data || !range) { wrongRequests++; return new Response('', { status: 400, headers: { 'Access-Control-Allow-Origin': '*' } }) }
    const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1
    if (start > end || start >= data.length) return new Response('', { status: 416, headers: { 'Access-Control-Allow-Origin': '*' } })
    rangeRequests++
    return new Response(data.subarray(start, end + 1), { status: 206, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length', 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) } })
  })
  const requestFilterSource = readFileSync(path.join(__dirname, '../src/renderer/helpers/player/utils.js'), 'utf8')
  const start = requestFilterSource.indexOf('export function requestFilter('), end = requestFilterSource.indexOf('\nexport function stopPowerSaveBlocker', start)
  if (start < 0 || end <= start) throw Error('Direct request filter unavailable')
  const filter = requestFilterSource.slice(start, end).replace('export function', 'function')
  const html = `<!doctype html><video muted playsinline></video><script src="/shaka.js"></script>`
  server = createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html) }
    else if (req.url === '/shaka.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(shaka) }
    else if (req.url === '/manifest.mpd') { res.writeHead(200, { 'Content-Type': 'application/dash+xml' }); res.end(manifest) }
    // Direct progressive playback uses the native media element, which may
    // report a rejected response as VIDEO_ERROR rather than BAD_HTTP_STATUS.
    else if (req.url === '/rejected.mp4') { res.writeHead(403, { 'Content-Type': 'video/mp4' }); res.end() }
    else if (req.url === '/reject-next' && req.method === 'POST') { rejectNextSegment = true; res.writeHead(204); res.end() }
    else { res.writeHead(404); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  browser = new BrowserWindow({ show: false, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  await browser.loadURL(`http://127.0.0.1:${server.address().port}/`)
  const result = await browser.webContents.executeJavaScript(`(async () => {
    const { SEGMENT } = shaka.net.NetworkingEngine.RequestType;
    const RequestType = { SEGMENT };
    ${filter}
    const video = document.querySelector('video');
    shaka.polyfill.installAll();
    const player = new shaka.Player();
    await player.attach(video);
    player.configure({ streaming: { bufferingGoal: 3, rebufferingGoal: 1, bufferBehind: 1, retryParameters: { maxAttempts: 1 } } });
    player.getNetworkingEngine().registerRequestFilter((type, request, context) => requestFilter(type, request, context, true));
    const wait = (predicate, label, timeout = 12000) => new Promise((resolve, reject) => { const start = Date.now(); const check = () => { if (predicate()) resolve(); else if (Date.now() - start > timeout) reject(Error('checkpoint timeout: ' + label)); else setTimeout(check, 100); }; check(); });
    await player.load('/manifest.mpd');
    await video.play();
    await wait(() => video.currentTime > 2, 'initial-play');
    video.currentTime = 12;
    await wait(() => video.currentTime > 13 && !video.seeking, 'seek');
    video.playbackRate = 2;
    await wait(() => video.currentTime > 17, 'progress');
    const before = video.currentTime;
    await fetch('/reject-next', { method: 'POST' });
    let failed = false;
    player.addEventListener('error', () => { failed = true });
    // Reload forces fresh range requests: a seek alone can hit a buffered
    // segment and never exercise the intended rejection.
    await player.unload();
    try { await player.load('/manifest.mpd', 25) } catch { failed = true }
    await wait(() => failed, 'segment-403');
    await player.unload();
    await player.load('/manifest.mpd', before);
    await video.play();
    await wait(() => video.currentTime > before + 1, 'restored-play');
    const restored = video.currentTime > before;
    await player.unload();
    let mediaCode = 0;
    player.addEventListener('error', event => { if (event.detail.code === shaka.util.Error.Code.VIDEO_ERROR) mediaCode = event.detail.data[0] || -1 });
    try { await player.load('/rejected.mp4', 0, 'video/mp4') } catch (error) { if (error.code === shaka.util.Error.Code.VIDEO_ERROR) mediaCode = error.data[0] || -1 }
    await wait(() => mediaCode !== 0, 'native-video-error');
    await player.unload();
    await player.load('/manifest.mpd', before);
    await video.play();
    await wait(() => video.currentTime > before + 1, 'native-error-restored');
    await player.destroy();
    return { restored, mediaCode };
  })()`)
  if (!result.restored || !result.mediaCode || !rejected || rangeRequests < 4 || wrongRequests || nativeRejectionStatus !== '[TV-Playback] native-media; http=403') throw Error(`Media checkpoints failed: recovered=${!!result.restored}; media-error=${!!result.mediaCode}; rejected=${rejected}; ranges=${rangeRequests}; invalid=${wrongRequests}; native-status=${!!nativeRejectionStatus}`)
  console.log('Synthetic Electron/Shaka DASH playback, seeking, 403 and native VIDEO_ERROR recovery passed; no live YouTube.')
  browser.destroy(); server.close(); clearTimeout(watchdog); app.exit(0)
}).catch(error => {
  console.error(`Synthetic media smoke failed: ${String(error?.message || 'unknown').replace(/https?:\/\/\S+/g, '<url>')}`)
  if (browser && !browser.isDestroyed()) browser.destroy()
  if (server) server.close()
  clearTimeout(watchdog); app.exit(1)
})
