// Offline TLS identity probe for the unshipped transport. It generates a
// disposable self-signed fixture certificate and connects only to loopback.
// The request adapter overrides DNS and port solely for this test, so this is
// not a test of real Google DNS, live YouTube or the production trust store.
const assert = require('node:assert/strict')
const https = require('node:https')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createAnonymousHlsTransport } = require('../src/main/nativeHlsTransportExperiment.cjs')
const options = { method: 'GET', credentials: 'omit', redirect: 'error', headers: {} }
const good = 'https://manifest.googlevideo.com/api/manifest/hls_playlist/synthetic'
const wrongHost = 'https://r1.googlevideo.com/api/manifest/hls_playlist/synthetic'
async function run() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mactube-hls-tls-fixture-'))
  let server
  try {
    const config = path.join(directory, 'fixture.cnf'), keyPath = path.join(directory, 'key.pem'), certPath = path.join(directory, 'cert.pem')
    fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=manifest.googlevideo.com\n[ext]\nsubjectAltName=DNS:manifest.googlevideo.com\n')
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '2', '-sha256', '-config', config], { stdio: 'ignore', timeout: 15000 })
    const key = fs.readFileSync(keyPath), cert = fs.readFileSync(certPath)
    let requests = 0
    server = https.createServer({ key, cert }, (_req, res) => { requests++; res.end('tls fixture') })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const lookup = async () => [{ address: '1.1.1.1', family: 4 }]
    const adapter = trust => (url, opts, callback) => https.request(url, {
      ...opts, port: server.address().port, lookup: (_host, _options, done) => done(null, '127.0.0.1', 4),
      ...(trust ? { ca: cert } : {})
    }, callback)
    const trusted = createAnonymousHlsTransport({ lookup, request: adapter(true), timeoutMs: 5000 })
    const response = await trusted(good, options)
    assert.equal(await new Response(response.body).text(), 'tls fixture')
    assert.equal(requests, 1)
    await assert.rejects(trusted(wrongHost, options), error => error.code === 'network-failed' && !error.message.includes('googlevideo'))
    const untrusted = createAnonymousHlsTransport({ lookup, request: adapter(false), timeoutMs: 5000 })
    await assert.rejects(untrusted(good, options), error => error.code === 'network-failed' && !error.message.includes('googlevideo'))
    assert.equal(requests, 1, 'mismatched and untrusted certificates did not reach HTTP handling')
    console.log('Offline anonymous HLS TLS certificate and hostname fixture passed')
  } finally {
    server?.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
