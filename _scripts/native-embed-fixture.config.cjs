// Offline UI fixture bundle; dependencies resolve from the temporary CI install.
const path = require('node:path')
const { VueLoaderPlugin } = require('vue-loader')
const modules = process.env.EMBED_NODE_MODULES
if (!modules || !path.isAbsolute(modules)) throw new Error('Expected absolute fixture dependency directory')
module.exports = {
  mode: 'production', target: 'electron-renderer',
  entry: path.join(__dirname, '../tests/native-mac-player/native-embed-fixture-entry.js'),
  output: { path: path.join(__dirname, '../.cache/native-embed-fixture'), filename: 'renderer.js' },
  module: { rules: [{ test: /\.vue$/, loader: 'vue-loader' }] },
  plugins: [new VueLoaderPlugin()],
  resolve: { extensions: ['.js', '.vue', '.json'], modules: [modules, 'node_modules'] },
  resolveLoader: { modules: [modules, 'node_modules'] }
}
