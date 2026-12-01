import { Arch, build, Platform } from 'electron-builder'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import config from './ebuilder.config.mjs'

const args = process.argv

/** @type {Map<import('electron-builder').Platform, Map<import('electron-builder').Arch, Array<string>>>} */
let targets
const platform = process.platform

if (platform === 'darwin') {
  let arch = Arch.x64

  if (args[2] === 'arm64') {
    arch = Arch.arm64
  }

  const nativeTestBuild = process.env.MACTUBE_NATIVE_TEST_BUILD === '1'
  const embedTestBuild = process.env.MACTUBE_EMBED_TEST_BUILD === '1'
  if (embedTestBuild && (nativeTestBuild || process.env.MACTUBE_NATIVE_PLAYER === '1')) throw new Error('Embed test must be a separate single-route build')
  if (nativeTestBuild && process.env.MACTUBE_NATIVE_PLAYER !== '1') throw new Error('Native test build requires the native player')
  if (nativeTestBuild) {
    // Keep the experimental app visibly separate from the normal MacTube app.
    // It still shares FreeTube data and the single-instance lock.
    config.productName = 'MacTube Native Test'
    // electron-builder expands these placeholders, not JavaScript.
    // eslint-disable-next-line no-template-curly-in-string
    config.artifactName = 'MacTube-Native-Test-${version}-${arch}.${ext}'
    config.extraResources.push({ from: '_scripts/native-player-experiment-marker.txt', to: 'mac-native/experiment-enabled.txt' })
  }
  if (process.env.MACTUBE_NATIVE_PLAYER === '1') {
    const nativeArch = arch === Arch.arm64 ? 'arm64' : 'x64'
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const compiled = spawnSync(process.execPath, [path.join(root, '_scripts/build-native-mac-player.cjs'), nativeArch], { stdio: 'inherit' })
    if (compiled.error) throw compiled.error
    if (compiled.status !== 0) throw new Error('Optional native player build failed')
    config.extraResources.push({ from: path.join(root, 'build/native', nativeArch, 'player.node'), to: 'mac-native/player.node' })
    config.extraResources.push({ from: path.join(root, 'src/native/licenses'), to: 'mac-native/licenses' })
  }
  if (embedTestBuild) {
    const nativeArch = arch === Arch.arm64 ? 'arm64' : 'x64'
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const compiled = spawnSync(process.execPath, [path.join(root, '_scripts/build-native-mac-embed.cjs'), nativeArch], { stdio: 'inherit' })
    if (compiled.error) throw compiled.error
    if (compiled.status !== 0) throw new Error('Experimental embed addon build failed')
    config.productName = 'MacTube Embed Test'
    // eslint-disable-next-line no-template-curly-in-string
    config.artifactName = 'MacTube-Embed-Test-${version}-${arch}.${ext}'
    config.extraResources.push({ from: path.join(root, 'build/native', nativeArch, 'embed.node'), to: 'mac-native/embed.node' })
    config.extraResources.push({ from: '_scripts/native-embed-experiment-marker.txt', to: 'mac-native/embed-enabled.txt' })
    config.extraResources.push({ from: path.join(root, 'src/native/licenses'), to: 'mac-native/licenses' })
  }
  // CI can inspect the opt-in app bundle without publishing a release.
  const nativePackageSmoke = process.env.MACTUBE_NATIVE_PACKAGE_SMOKE === '1'
  if (nativePackageSmoke && process.env.MACTUBE_NATIVE_PLAYER !== '1' && !embedTestBuild) throw new Error('Native package smoke requires an experimental player build')
  targets = Platform.MAC.createTarget(nativePackageSmoke ? ['zip'] : ['DMG', 'zip', '7z'], arch)
} else if (platform === 'win32') {
  let arch = Arch.x64

  if (args[2] === 'arm64') {
    arch = Arch.arm64
  }

  targets = Platform.WINDOWS.createTarget(['nsis', 'zip', '7z', 'portable'], arch)
} else if (platform === 'linux') {
  let arch = Arch.x64

  if (args[2] === 'arm64') {
    arch = Arch.arm64
  }

  targets = Platform.LINUX.createTarget(['deb', 'zip', '7z', 'rpm', 'AppImage', 'pacman'], arch)
}

const output = await build({ targets, config, publish: 'never' })
console.log(output)
