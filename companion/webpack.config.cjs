const path = require('node:path')
module.exports = [
  { name: 'main', mode: 'production', target: 'electron-main', entry: path.resolve(__dirname, 'main.js'), output: { path: path.resolve(__dirname, 'output'), filename: 'main.cjs' }, devtool: false },
  { name: 'proof', mode: 'production', target: 'web', entry: path.resolve(__dirname, 'proof.js'), output: { path: path.resolve(__dirname, 'output'), filename: 'proof.js' }, devtool: false }
]
