// Compile the optional, non-fixture Node-API addon on macOS. It is not wired
// into playback yet. Building this binary alone does not make a usable app.
const { spawnSync } = require('node:child_process')
const { existsSync, mkdirSync } = require('node:fs')
const path = require('node:path')

if (process.platform !== 'darwin') throw new Error('Native Mac player requires a macOS build host')
const arch = process.argv[2]
if (arch !== 'x64' && arch !== 'arm64') throw new Error('Expected x64 or arm64')
const nodeHeaders = path.resolve(path.dirname(process.execPath), '../include/node')
if (!existsSync(path.join(nodeHeaders, 'node_api.h'))) throw new Error('Node-API headers not found next to the build Node installation')
const root = path.resolve(__dirname, '..')
const output = path.join(root, 'build/native', arch, 'player.node')
mkdirSync(path.dirname(output), { recursive: true })
const expectedArch = arch === 'x64' ? 'x86_64' : 'arm64'
const args = [
  'clang++', '-std=c++17', '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
  '-DNODE_GYP_MODULE_NAME=mactube_player', '-arch', expectedArch, `-I${nodeHeaders}`,
  '-framework', 'AppKit', '-framework', 'AVFoundation', '-framework', 'AVKit',
  '-framework', 'CoreMedia', '-framework', 'CoreVideo',
  path.join(root, 'src/native/mactube-player.mm'), '-o', output
]
const compiler = spawnSync('xcrun', args, { stdio: 'inherit' })
if (compiler.error) throw compiler.error
if (compiler.status !== 0) process.exit(compiler.status || 1)
const verify = spawnSync('lipo', ['-archs', output], { encoding: 'utf8' })
if (verify.error) throw verify.error
if (verify.status !== 0 || verify.stdout.trim() !== expectedArch) throw new Error('Native addon architecture verification failed')
console.log(`Built optional native addon for ${arch}`)
