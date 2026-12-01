// Offline local wrapper policy and lifecycle tests. No external network.
const assert = require('node:assert/strict')
const http = require('node:http')
const net = require('node:net')
const { createEmbedWrapper } = require('../src/main/nativeEmbedWrapperExperiment.cjs')
function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, options, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }))
      response.on('error', reject)
    })
    req.on('error', reject); req.end()
  })
}
async function run() {
  let stage = 'setup'
  const watchdog = setTimeout(() => { console.error(`Embed wrapper fixture timed out: ${stage}`); process.exit(1) }, 5000)
  for (const id of ['', 'bad', 'abcdefghij/', 'https://evil.invalid']) assert.throws(() => createEmbedWrapper(id), /Invalid embed input/)
  assert.throws(() => createEmbedWrapper('abcdefghijk', { autoplay: 'yes' }), /Invalid embed input/)
  const wrapper = createEmbedWrapper('abcdefghijk')
  const address = await wrapper.start(), url = new URL(address)
  assert.equal(url.hostname, '127.0.0.1')
  assert.match(url.pathname, /^\/v1\/[a-f0-9]{32}\/index\.html$/)
  const response = await get(address)
  assert.equal(response.status, 200); assert.match(response.headers['content-type'], /^text\/html/)
  assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.headers['x-content-type-options'], 'nosniff')
  assert.match(response.body, /https:\/\/www.youtube.com\/embed\/abcdefghijk/)
  assert.match(response.body, /autoplay=0/); assert(!response.headers['set-cookie'])
  assert.equal((await get(address, { headers: { Host: 'evil.invalid' } })).status, 404)
  assert.equal((await get(address, { headers: { Origin: 'https://evil.invalid' } })).status, 404)
  assert.equal((await get(address, { method: 'POST' })).status, 404)
  assert.equal((await get(address + '?x=1')).status, 404)
  assert.equal((await get(address.replace(/\/v1\/[a-f0-9]{32}\//, '/v1/' + '0'.repeat(32) + '/'))).status, 404)
  assert.equal((await get(`http://127.0.0.1:${url.port}/`)).status, 404)
  await assert.rejects(wrapper.start(), /unavailable/)
  const socket = net.connect(Number(url.port), '127.0.0.1')
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  const closed = new Promise(resolve => socket.once('close', resolve))
  socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n') // incomplete client headers
  stage = 'socket close'
  wrapper.stop(); wrapper.stop(); await closed
  await assert.rejects(get(address))
  await assert.rejects(wrapper.start(), /unavailable/)
  const next = createEmbedWrapper('lmnopqrstuv', { autoplay: true })
  const nextUrl = await next.start()
  assert.notEqual(new URL(nextUrl).pathname, url.pathname)
  assert.match((await get(nextUrl)).body, /autoplay=1/)
  next.stop()
  stage = 'cancel pending startup'
  const interrupted = createEmbedWrapper('abcdefghijk')
  const pending = interrupted.start()
  interrupted.stop()
  await assert.rejects(pending, /unavailable/)
  clearTimeout(watchdog)
  console.log('Offline anonymous embed wrapper capability, confinement and lifecycle passed')
}
run().catch(error => { console.error(error); process.exitCode = 1 })
