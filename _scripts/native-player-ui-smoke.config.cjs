const path = require('node:path')
const { VueLoaderPlugin } = require('vue-loader')
const MiniCssExtractPlugin = require('mini-css-extract-plugin')
module.exports = {
  mode: 'production', target: 'electron-renderer',
  entry: path.join(__dirname, process.env.NATIVE_UI_INTEGRATED === '1' ? '../tests/native-mac-player/native-ui-integrated-entry.js' : '../tests/native-mac-player/native-ui-smoke-entry.js'),
  output: { path: path.join(__dirname, '../.cache/native-ui-smoke'), filename: process.env.NATIVE_UI_INTEGRATED === '1' ? 'renderer-integrated.js' : 'renderer.js' },
  module: { rules: [
    { test: /\.vue$/, loader: 'vue-loader' },
    { test: /\.css$/, use: [MiniCssExtractPlugin.loader, 'css-loader'] }
  ] },
  plugins: [new VueLoaderPlugin(), new MiniCssExtractPlugin({ filename: 'renderer.css' })],
  resolve: { extensions: ['.js', '.vue', '.json'] }
}
