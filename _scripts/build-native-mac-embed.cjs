// Build only for an explicitly marked experimental embed app, never the
// standard MacTube release. The local fixture override is never enabled here.
const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync } = require('node:fs')
const path = require('node:path')
if (process.platform !== 'darwin' || process.env.MACTUBE_EMBED_TEST_BUILD !== '1') throw new Error('Embed addon requires an explicit macOS test build')
const arch = process.argv[2]
if (arch !== 'x64' && arch !== 'arm64') throw new Error('Expected x64 or arm64')
const headers = path.resolve(path.dirname(process.execPath), '../include/node')
if (!existsSync(path.join(headers, 'node_api.h'))) throw new Error('Node-API headers unavailable')
const root = path.resolve(__dirname, '..'), output = path.join(root, 'build/native', arch, 'embed.node')
mkdirSync(path.dirname(output), { recursive: true })
const expected = arch === 'x64' ? 'x86_64' : 'arm64'
const result = spawnSync('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
  '-DNODE_GYP_MODULE_NAME=mactube_embed_experiment', '-DMACTUBE_EMBED_EXPERIMENT=1', '-arch', expected,
  `-I${headers}`, '-framework', 'AppKit', '-framework', 'WebKit', path.join(root, 'src/native/mactube-embed-experiment.mm'), '-o', output], { stdio: 'inherit' })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status || 1)
const verify = spawnSync('lipo', ['-archs', output], { encoding: 'utf8' })
if (verify.error) throw verify.error
if (verify.status !== 0 || verify.stdout.trim() !== expected) throw new Error('Native embed addon architecture verification failed')
console.log(`Built experimental embed addon for ${arch}`)
