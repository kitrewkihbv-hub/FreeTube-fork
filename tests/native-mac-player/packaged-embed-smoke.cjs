// Exercise the actual packaged Electron app and its trusted preload/IPC in a
// clean CI profile. CI maps www.youtube.com to loopback before this runs.
// The fixed synthetic video ID cannot reach YouTube; no account is loaded.
const { spawn } = require('node:child_process')
const path = require('node:path')
const { mkdirSync } = require('node:fs')
const dns = require('node:dns/promises')
const assert = require('node:assert/strict')
const app = process.argv[2]
if (!app) throw new Error('Pass the packaged app executable')
if (process.env.PACKAGED_EMBED_OFFLINE !== '1') throw new Error('Loopback DNS guard is required')
const port = 19227
mkdirSync(path.join(process.env.RUNNER_TEMP, 'packaged-embed-home'), { recursive: true })
const child = spawn(app, [
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${path.join(process.env.RUNNER_TEMP, 'packaged-embed-profile')}`,
  '--proxy-server=http://127.0.0.1:1',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE bundle'
], { stdio: 'ignore', env: { ...process.env, HOME: path.join(process.env.RUNNER_TEMP, 'packaged-embed-home') } })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function target() {
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Packaged app exited before renderer was available')
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find(item => item.type === 'page' && item.url.startsWith('app://bundle/'))
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch { /* application is starting */ }
    await wait(300)
  }
  throw new Error('Packaged app renderer did not become available')
}
async function run() {
  const socket = new WebSocket(await target())
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let next = 0
  const pending = new Map()
  const consoleFlags = new Set()
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.method === 'Runtime.consoleAPICalled' || msg.method === 'Runtime.exceptionThrown') {
      const text = JSON.stringify(msg.params)
      for (const [pattern, flag] of [
        [/Unable to load preload/i, 'preload-load-error'],
        [/Cannot find module.*electron/i, 'electron-module-missing'],
        [/contextBridge/i, 'context-bridge-error'],
        [/ReferenceError/i, 'reference-error'],
        [/TypeError/i, 'type-error'],
        [/ERR_[A-Z_]+/, 'network-error']
      ]) if (pattern.test(text)) consoleFlags.add(flag)
    }
    const handler = pending.get(msg.id)
    if (handler) { pending.delete(msg.id); msg.error ? handler.reject(Error('DevTools command failed')) : handler.resolve(msg.result) }
  })
  socket.send(JSON.stringify({ id: 99999, method: 'Runtime.enable' }))
  async function evaluate(expression) {
    const id = ++next
    const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    const result = await promise
    if (result.exceptionDetails) throw Error('Renderer bridge evaluation failed')
    return result.result.value
  }
  const deadline = Date.now() + 30000
  let mode
  while (Date.now() < deadline) {
    mode = await evaluate('window.ftElectron ? window.ftElectron.getNativePlayerMode() : null')
    if (mode !== null && mode !== undefined) break
    await wait(300)
  }
  // Fixed categories only; do not log URLs, user data or unfiltered exceptions.
  if (mode !== 'embed') {
    const state = await evaluate("JSON.stringify({ bridge: typeof window.ftElectron, method: typeof window.ftElectron?.getNativePlayerMode, ready: document.readyState, appRoot: !!document.querySelector('#app'), appChildren: document.querySelector('#app')?.childElementCount, scripts: document.scripts.length, errorPage: document.body?.innerText?.includes('ERR_') === true, origin: location.protocol })")
    const safeMode = typeof mode === 'string' && /^[a-z-]{1,30}$/.test(mode) ? mode : String(mode === null ? 'null' : typeof mode)
    throw Error(`Packaged embed availability: ${safeMode}; renderer=${state}; flags=${Array.from(consoleFlags).join(',') || 'none'}`)
  }
  const result = await evaluate("window.ftElectron.startNativeEmbed('invalid', {x: 10, y: 10, width: 320, height: 180}, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')")
  assert.equal(result?.status, 'invalid-input', 'Packaged IPC reaches the guarded embed broker')
  // Allow initial SPA navigation/first-run redirection to settle before owning
  // a native surface; the broker deliberately releases on in-page navigation.
  let priorHash = null, stableSince = Date.now()
  for (let i = 0; i < 30; i++) {
    const hash = await evaluate('location.hash')
    if (hash !== priorHash) { priorHash = hash; stableSince = Date.now() }
    if (Date.now() - stableSince >= 2000) break
    await wait(200)
  }
  const resolved = await dns.lookup('www.youtube.com', { all: true })
  if (!resolved.length || resolved.some(result => !['127.0.0.1', '::1'].includes(result.address))) throw Error('Synthetic embed DNS guard failed')
  const start = await evaluate("window.ftElectron.startNativeEmbed('abcdefghijk', {x: 10, y: 10, width: 320, height: 180}, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')")
  if (start?.status !== 'source-set') {
    const status = ['unavailable', 'denied', 'invalid-input', 'busy', 'cancelled'].includes(start?.status) ? start.status : 'unexpected'
    throw Error(`Packaged embed start: ${status}`)
  }
  let snapshot
  const loadDeadline = Date.now() + 20000
  do {
    snapshot = await evaluate("window.ftElectron.getNativeEmbedSnapshot('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')")
    if (snapshot?.status !== 'ok' || ['loaded', 'failed'].includes(snapshot.phase)) break
    await wait(300)
  } while (Date.now() < loadDeadline)
  const stopped = await evaluate("window.ftElectron.stopNativeEmbed('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')")
  if (stopped?.status !== 'stopped') {
    const safe = value => ['denied', 'unavailable', 'ok', 'stopped'].includes(value) ? value : 'unexpected'
    throw Error(`Packaged embed lost ownership: snapshot=${safe(snapshot?.status)} stop=${safe(stopped?.status)}`)
  }
  if (snapshot?.status !== 'ok' || snapshot.phase !== 'loaded') {
    const phase = ['preparing', 'loading', 'failed'].includes(snapshot?.phase) ? snapshot.phase : 'unexpected'
    throw Error(`Packaged embed wrapper: ${phase}`)
  }
  await evaluate("location.hash = '/watch/abcdefghijk'; true")
  const watchDeadline = Date.now() + 25000
  let watchState = 'loading'
  while (Date.now() < watchDeadline) {
    watchState = await evaluate("document.body.innerText.includes('The experimental native source is unavailable') ? 'unavailable' : document.body.innerText.includes('Experimental YouTube embed') ? 'embed' : 'loading'")
    if (watchState !== 'loading') break
    await wait(300)
  }
  if (watchState !== 'embed') throw Error(`Packaged Watch route: ${watchState}`)
  await wait(3500)
  watchState = await evaluate("document.body.innerText.includes('The experimental native source is unavailable') ? 'unavailable' : document.body.innerText.includes('Experimental YouTube embed') ? 'embed' : 'loading'")
  if (watchState !== 'embed') throw Error(`Packaged Watch after mount: ${watchState}`)
  socket.close()
  console.log('Packaged preload, guarded IPC, native WebKit and Watch route passed')
}
const timer = setTimeout(() => { console.error('::error::Packaged app smoke timed out'); child.kill('SIGTERM'); process.exit(1) }, 90000)
run().then(() => { clearTimeout(timer); child.kill('SIGTERM') }).catch(error => {
  console.error(`::error::${error.message}`)
  clearTimeout(timer); child.kill('SIGTERM'); process.exitCode = 1
})
