import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { build, Platform, Arch } from 'electron-builder'
const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'companion/output')
await mkdir(out, { recursive: true })
for (const file of ['index.html', 'renderer.js', 'preload.cjs', 'style.css']) await cp(path.join(root, 'companion', file), path.join(out, file))
const shaka = path.join(path.dirname(require.resolve('shaka-player/package.json')), 'dist/shaka-player.compiled.js')
await cp(shaka, path.join(out, 'shaka.js'))
await writeFile(path.join(out, 'package.json'), JSON.stringify({ name: 'mactube-backup', productName: 'MacTube Backup', version: '0.1.0', main: 'main.cjs', license: 'AGPL-3.0-or-later' }, null, 2))
await cp(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'))
// Keep notices for the libraries packaged into the executable and player.
const notices = []
const dependencyRoot = path.dirname(require.resolve('youtubei.js/package.json'))
for (const [name, entry] of [['youtubei.js', 'youtubei.js'], ['bgutils-js', 'bgutils-js/utils'], ['shaka-player', 'shaka-player'], ['@bufbuild/protobuf', '@bufbuild/protobuf'], ['fflate', 'fflate'], ['meriyah', 'meriyah']]) {
  let dir = path.dirname(require.resolve(entry, { paths: [dependencyRoot, root] }))
  let pkg
  while (dir !== path.dirname(dir)) {
    try {
      const candidate = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
      if (candidate.name === name) {
        if (name === '@bufbuild/protobuf') { pkg = candidate; break }
        try { await readFile(path.join(dir, 'LICENSE')); pkg = candidate; break } catch {
          try { await readFile(path.join(dir, 'LICENSE.md')); pkg = candidate; break } catch {}
        }
      }
    } catch {}
    dir = path.dirname(dir)
  }
  if (!pkg) throw new Error(`Missing package information for ${name}`)
  let license
  if (name === '@bufbuild/protobuf') {
    const apacheDir = path.dirname(require.resolve('shaka-player/package.json'))
    const bsdFile = path.join(dir, 'dist/esm/wire/varint.js')
    const bsd = (await readFile(bsdFile, 'utf8')).split('\n/**')[0].split('\n').map(line => line.replace(/^\/\/ ?/, '')).join('\n')
    license = (await readFile(path.join(apacheDir, 'LICENSE'), 'utf8')) + '\n\n' + bsd
  } else {
    try { license = await readFile(path.join(dir, 'LICENSE'), 'utf8') } catch { license = await readFile(path.join(dir, 'LICENSE.md'), 'utf8') }
  }
  notices.push(`--- ${name} ${pkg.version} (${pkg.license}) ---\n${license}`)
}
await writeFile(path.join(out, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'))
if (process.argv.includes('--mac')) {
  const arch = process.argv.includes('--arm64') ? Arch.arm64 : Arch.x64
  await build({ targets: Platform.MAC.createTarget(['dmg', 'zip'], arch), publish: 'never', config: {
    electronVersion: require('electron/package.json').version,
    appId: 'io.mactube.backup', productName: 'MacTube Backup', directories: { app: out, output: path.join(root, 'companion-build') },
    files: ['**/*'], beforeBuild: () => Promise.resolve(false),
    mac: { category: 'public.app-category.video', icon: path.join(root, '_icons/mactube.icns'), identity: '-' },
    artifactName: 'MacTube-Backup-${version}-${arch}.${ext}',
  } })
}
