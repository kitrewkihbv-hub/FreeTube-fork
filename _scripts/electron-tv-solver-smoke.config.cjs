// Bundle the actual TV solver and sandbox-frame listener for a macOS smoke test.
const path = require('node:path')
module.exports = {
  mode: 'production',
  target: 'electron-main',
  entry: path.join(__dirname, 'electron-tv-solver-smoke.cjs'),
  output: { path: path.join(__dirname, '../.cache/electron-tv-solver-smoke'), filename: 'main.cjs' },
  module: { rules: [{ resourceQuery: /tvSolverSource/, type: 'asset/source' }] },
  node: { __dirname: false, __filename: false }
}
