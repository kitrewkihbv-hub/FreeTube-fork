# MacTube Backup (experimental standalone prototype)

This is a separate Electron application and does not read, write or use MacTube's data, account tokens or settings. It supports anonymous search, YouTube video links, and tries a bounded list of YouTube client profiles for direct DASH/progressive streams. It cannot sign in, browse subscriptions, report watch history, play live streams or play SABR streams. The video ID and search queries are sent to YouTube. Thumbnails are fetched from YouTube's image CDN. There is no third-party server.

SmartTube reference inspected: [`FormatInfoWrapper.kt`](https://github.com/yuliskov/MediaServiceCore/blob/3e82ef2096cd46850c9f8e90e901b5e7cb64269d/youtubeapi/src/main/java/com/liskovsoft/youtubeapi/service/internal/FormatInfoWrapper.kt) tries multiple player clients; [`PoTokenWebView4.kt`](https://github.com/yuliskov/MediaServiceCore/blob/3e82ef2096cd46850c9f8e90e901b5e7cb64269d/youtubeapi/src/main/java/com/liskovsoft/youtubeapi/app/potokennp2/generators/PoTokenWebView4.kt) pairs a homepage challenge with its configuration; [`WebPoTokenProvider.kt`](https://github.com/yuliskov/MediaServiceCore/blob/3e82ef2096cd46850c9f8e90e901b5e7cb64269d/youtubeapi/src/main/java/com/liskovsoft/youtubeapi/app/potokennp2/WebPoTokenProvider.kt) initializes a visitor-bound proof before minting a video-bound proof. This is independently written and **not** SmartTube or a port of its Android player. Unlike SmartTube, this prototype does not implement TV proof generation, account OAuth, or SABR. It uses youtubei.js, bgutils-js and Shaka Player.

A proof is minted only for Web and is not cached. For direct Web formats, this prototype follows SmartTube's current content-bound proof selection; the visitor-bound proof is generated but is not indiscriminately added to streams. YouTube may reject any client or proof, and its behavior may change. Offline tests cannot establish playback, proof acceptance, or a fix for a 0:59 freeze. No Mac or real YouTube playback was tested.

## Local development

From the repository root, after installing dependencies:

```
pnpm exec webpack --config companion/webpack.config.cjs
node companion/build.mjs
pnpm exec electron companion/output
```

To package a Mac app on macOS, run `node companion/build.mjs --mac` (add `--arm64` for Apple Silicon). The app is ad-hoc signed, not notarized. The output and build directories are generated and ignored.
