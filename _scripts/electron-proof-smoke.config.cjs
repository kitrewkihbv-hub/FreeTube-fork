// Bundle the real main-process proof generator for an offline Electron smoke test.
const path = require('node:path')
module.exports = {
  mode: 'production',
  target: 'electron-main',
  entry: path.join(__dirname, 'electron-proof-smoke.cjs'),
  output: { path: path.join(__dirname, '../.cache/electron-proof-smoke'), filename: 'main.cjs' },
  node: { __dirname: false, __filename: false }
}
