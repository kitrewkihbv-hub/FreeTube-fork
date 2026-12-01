// Exercise the actual packaged Electron app and its trusted preload/IPC in a
// clean CI profile. This test does not request a valid video or open WebKit.
// A fixed invalid video ID checks the broker without contacting YouTube.
const { spawn } = require('node:child_process')
const path = require('node:path')
const { mkdirSync } = require('node:fs')
const assert = require('node:assert/strict')
const app = process.argv[2]
if (!app) throw new Error('Pass the packaged app executable')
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
  socket.close()
  console.log('Packaged app preload, availability and guarded embed IPC passed')
}
const timer = setTimeout(() => { console.error('::error::Packaged app smoke timed out'); child.kill('SIGTERM'); process.exit(1) }, 90000)
run().then(() => { clearTimeout(timer); child.kill('SIGTERM') }).catch(error => {
  console.error(`::error::${error.message}`)
  clearTimeout(timer); child.kill('SIGTERM'); process.exitCode = 1
})
