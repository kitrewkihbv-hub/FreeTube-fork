// Experimental macOS AVPlayer addon, compiled only for opt-in builds.
// Only main-process code may access the addon; renderer-provided pointers and
// URLs must never be passed to it. URL validation here is defense in depth.
// MACTUBE_NATIVE_TEST adds synthetic local fixtures for offline CI only and is
// never enabled by the packaging build.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <CoreVideo/CoreVideo.h>
#include <node_api.h>
#include <cmath>
#include <string>
#if defined(MACTUBE_NATIVE_TEST) && defined(MACTUBE_HLS_PROXY_TEST)
#include "mactube-hls-fixture-proxy.h"
static MTHLSFixtureProxy *fixtureProxy = nil;
#endif

static AVPlayerView *view = nil;
static AVPlayer *player = nil;
static AVPlayerItemVideoOutput *videoOutput = nil;

static napi_value fail(napi_env env, const char *text) {
  napi_throw_error(env, nullptr, text);
  return nullptr;
}
static bool mainThread(napi_env env) {
  if ([NSThread isMainThread]) return true;
  napi_throw_error(env, nullptr, "Native player must run on the main thread");
  return false;
}
static napi_value empty(napi_env env) { napi_value value; napi_get_undefined(env, &value); return value; }
static void destroyPlayer() {
  [player pause];
  [player replaceCurrentItemWithPlayerItem:nil];
#if defined(MACTUBE_NATIVE_TEST) && defined(MACTUBE_HLS_PROXY_TEST)
  [fixtureProxy stop];
  fixtureProxy = nil;
#endif
  [view removeFromSuperview];
  view.player = nil;
  view = nil;
  player = nil;
  videoOutput = nil;
}

static AVPlayerItem *makeItem(NSURL *url) {
  AVPlayerItem *item = [AVPlayerItem playerItemWithURL:url];
  videoOutput = [[AVPlayerItemVideoOutput alloc] initWithPixelBufferAttributes:@{
    (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)
  }];
  [item addOutput:videoOutput];
  return item;
}

static napi_value attach(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool isBuffer = false;
  if (argc != 1 || napi_is_buffer(env, argv[0], &isBuffer) != napi_ok || !isBuffer) return fail(env, "Expected an Electron native view handle");
  void *bytes = nullptr; size_t length = 0;
  napi_get_buffer_info(env, argv[0], &bytes, &length);
  if (length != sizeof(void *)) return fail(env, "Unexpected native view handle size");
  NSView *parent = (__bridge NSView *)(*static_cast<void **>(bytes));
  if (!parent || ![parent isKindOfClass:[NSView class]]) return fail(env, "Native view unavailable");
  destroyPlayer();
  view = [[AVPlayerView alloc] initWithFrame:parent.bounds];
  view.autoresizingMask = NSViewNotSizable;
  view.hidden = YES;
  // MacTube's renderer supplies controls outside this native view.
  view.controlsStyle = AVPlayerViewControlsStyleNone;
  player = [[AVPlayer alloc] init];
  player.muted = NO;
  view.player = player;
  [parent addSubview:view positioned:NSWindowAbove relativeTo:nil];
  napi_value result; napi_get_boolean(env, view.superview == parent, &result); return result;
}

// Top-left coordinates in Electron content-view points. Offscreen or partial
// frames are hidden rather than covering unrelated MacTube controls.
static napi_value setFrame(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 4; napi_value argv[4]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  double x = 0, y = 0, width = 0, height = 0;
  double *values[] = { &x, &y, &width, &height };
  if (!view || !view.superview || argc != 4) return fail(env, "Native player not attached");
  for (size_t i = 0; i < 4; i++) {
    if (napi_get_value_double(env, argv[i], values[i]) != napi_ok || !std::isfinite(*values[i]) || std::abs(*values[i]) > 100000) return fail(env, "Invalid native frame");
  }
  if (width <= 0 || height <= 0) return fail(env, "Invalid native frame");
  NSView *parent = view.superview;
  NSRect bounds = parent.bounds;
  NSRect target = NSMakeRect(NSMinX(bounds) + x,
    [parent isFlipped] ? NSMinY(bounds) + y : NSMaxY(bounds) - y - height,
    width, height);
  view.hidden = !NSContainsRect(bounds, target);
  if (!view.hidden) view.frame = target;
  napi_value visible; napi_get_boolean(env, !view.hidden, &visible); return visible;
}

#if defined(MACTUBE_NATIVE_TEST)
static napi_value loadFile(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  if (argc != 1 || napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok || length == 0 || length > 4096) return fail(env, "Expected fixture file path");
  std::string path(length + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], path.data(), path.size(), &length);
  path.resize(length);
  NSString *file = [NSString stringWithUTF8String:path.c_str()];
  if (!file || ![file isAbsolutePath] || ![[NSFileManager defaultManager] fileExistsAtPath:file]) return fail(env, "Fixture file unavailable");
  AVPlayerItem *item = makeItem([NSURL fileURLWithPath:file]);
  [player replaceCurrentItemWithPlayerItem:item];
  [player play];
  return empty(env);
}

// Test-only loopback source. Production must have a separate, restrictive URL
// policy and must never expose this API to an untrusted renderer.
static napi_value loadLocalHls(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 2; napi_value argv[2]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  bool autoplay = true;
  if ((argc != 1 && argc != 2) || (argc == 2 && napi_get_value_bool(env, argv[1], &autoplay) != napi_ok) ||
      napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok || length == 0 || length > 2048) return fail(env, "Expected loopback HLS URL");
  std::string value(length + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], value.data(), value.size(), &length);
  value.resize(length);
  NSString *raw = [NSString stringWithUTF8String:value.c_str()];
  NSURLComponents *url = raw ? [NSURLComponents componentsWithString:raw] : nil;
  if (!url || ![url.scheme isEqualToString:@"http"] || ![url.host isEqualToString:@"127.0.0.1"] ||
      !url.port || url.user || url.password || url.query || url.fragment) {
    return fail(env, "Untrusted test HLS URL");
  }
  bool allowedPath = [url.path isEqualToString:@"/fixture.m3u8"];
#if defined(MACTUBE_HLS_PROXY_TEST)
  // Fixture-only opaque loopback capability, never accepted in release builds.
  allowedPath = allowedPath || [url.path rangeOfString:@"^/v1/[0-9a-f]{32}/[0-9a-f]{32}/index\\.m3u8$" options:NSRegularExpressionSearch].location != NSNotFound;
#endif
  if (!allowedPath) {
    return fail(env, "Untrusted test HLS URL");
  }
  [player replaceCurrentItemWithPlayerItem:makeItem(url.URL)];
  if (autoplay) [player play];
  return empty(env);
}

#if defined(MACTUBE_HLS_PROXY_TEST)
static NSString *fixtureString(napi_env env, napi_value value, size_t max) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length > max) return nil;
  std::string text(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, text.data(), text.size(), &length) != napi_ok) return nil;
  text.resize(length);
  if (text.find('\0') != std::string::npos) return nil;
  return [NSString stringWithUTF8String:text.c_str()];
}
static bool fixtureN(NSString *value) {
  if (!value || value.length > 256) return false;
  NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"];
  return [value rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}
static napi_value fixturePlayerErrors(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  napi_value result; napi_create_array(env, &result);
  NSError *error = player.currentItem.error;
  NSArray<NSString *> *allowed = @[ @"AVFoundationErrorDomain", @"NSOSStatusErrorDomain", @"NSURLErrorDomain", @"CoreMediaErrorDomain" ];
  for (uint32_t i = 0; i < 4 && error; i++) {
    napi_value entry, domain, code; napi_create_object(env, &entry);
    NSString *safeDomain = [allowed containsObject:error.domain] ? error.domain : @"other";
    napi_create_string_utf8(env, safeDomain.UTF8String, NAPI_AUTO_LENGTH, &domain);
    napi_create_int64(env, error.code, &code);
    napi_set_named_property(env, entry, "domain", domain); napi_set_named_property(env, entry, "code", code);
    napi_set_element(env, result, i, entry);
    id underlying = error.userInfo[NSUnderlyingErrorKey];
    error = [underlying isKindOfClass:[NSError class]] ? underlying : nil;
  }
  return result;
}
static napi_value fixtureProxyTrace(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!fixtureProxy) return fail(env, "Fixture proxy not active");
  napi_value result; napi_create_array(env, &result);
  uint32_t index = 0;
  for (NSDictionary *entry in fixtureProxy.trace) {
    napi_value item; napi_create_object(env, &item);
    for (NSString *key in @[ @"playlist", @"size", @"requestedOffset", @"currentOffset", @"requestedLength", @"all", @"count" ]) {
      napi_value value;
      if ([key isEqualToString:@"playlist"] || [key isEqualToString:@"all"]) napi_get_boolean(env, [entry[key] boolValue], &value);
      else napi_create_int64(env, [entry[key] longLongValue], &value);
      napi_set_named_property(env, item, key.UTF8String, value);
    }
    napi_set_element(env, result, index++, item);
  }
  return result;
}
static napi_value fixtureProxyStats(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!fixtureProxy) return fail(env, "Fixture proxy not active");
  napi_value result; napi_create_object(env, &result);
  const char *names[] = { "accepted", "rejected", "responses", "playlists", "media", "rewriteFailures" };
  NSInteger values[] = { fixtureProxy.acceptedCount, fixtureProxy.rejectedCount, fixtureProxy.responseCount,
    fixtureProxy.playlistCount, fixtureProxy.mediaCount, fixtureProxy.rewriteFailureCount };
  for (size_t i = 0; i < sizeof(values) / sizeof(values[0]); i++) {
    napi_value value; napi_create_int32(env, (int32_t)values[i], &value); napi_set_named_property(env, result, names[i], value);
  }
  return result;
}
static napi_value loadFixtureProxy(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 3; napi_value argv[3]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc != 3) return fail(env, "Invalid fixture proxy input");
  NSString *raw = fixtureString(env, argv[0], 2048);
  NSString *unsolved = fixtureString(env, argv[1], 256);
  NSString *solved = fixtureString(env, argv[2], 256);
  NSURLComponents *components = raw ? [NSURLComponents componentsWithString:raw] : nil;
  if (!components || ![components.scheme isEqualToString:@"http"] || ![components.host isEqualToString:@"127.0.0.1"] ||
      !components.port || components.port.integerValue < 1 || components.port.integerValue > 65535 ||
      ![components.path isEqualToString:@"/fixture.m3u8"] || components.user || components.password || components.fragment ||
      !fixtureN(unsolved) || !fixtureN(solved) || ((unsolved.length == 0) != (solved.length == 0))) {
    return fail(env, "Invalid fixture proxy input");
  }
  [player pause];
  [player replaceCurrentItemWithPlayerItem:nil];
  [fixtureProxy stop];
  fixtureProxy = [[MTHLSFixtureProxy alloc] initWithPort:components.port.integerValue unsolved:unsolved solved:solved];
  NSURL *proxyURL = [fixtureProxy proxyURL:components.URL];
  if (!proxyURL) return fail(env, "Invalid fixture proxy input");
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:proxyURL options:nil];
  [asset.resourceLoader setDelegate:fixtureProxy queue:dispatch_get_main_queue()];
  AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:asset];
  videoOutput = [[AVPlayerItemVideoOutput alloc] initWithPixelBufferAttributes:@{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA) }];
  [item addOutput:videoOutput];
  [player replaceCurrentItemWithPlayerItem:item];
  [player play];
  return empty(env);
}
#endif
#endif // MACTUBE_NATIVE_TEST

#if defined(MACTUBE_HLS_LOOPBACK_EXPERIMENT)
// Unshipped capability for a separately compiled experiment. The main process
// must create and own the loopback proxy and must never accept this URL from a
// renderer. A syntactically valid capability is not proof of proxy ownership.
// This does not constrain AVPlayer's behavior or prove network isolation.
static napi_value loadExperimentalLoopback(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  if (argc != 1 || napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok || length == 0 || length > 256) return fail(env, "Invalid experimental HLS source");
  std::string value(length + 1, '\0');
  if (napi_get_value_string_utf8(env, argv[0], value.data(), value.size(), &length) != napi_ok) return fail(env, "Invalid experimental HLS source");
  value.resize(length);
  if (value.find('\0') != std::string::npos) return fail(env, "Invalid experimental HLS source");
  NSString *raw = [NSString stringWithUTF8String:value.c_str()];
  NSURLComponents *url = raw ? [NSURLComponents componentsWithString:raw] : nil;
  bool allowedPath = [url.percentEncodedPath rangeOfString:@"^/v1/[0-9a-f]{32}/[0-9a-f]{32}/index\\.m3u8$" options:NSRegularExpressionSearch].location != NSNotFound;
  if (!url || ![url.scheme isEqualToString:@"http"] || ![url.host isEqualToString:@"127.0.0.1"] ||
      !url.port || url.port.integerValue < 1 || url.port.integerValue > 65535 || url.user || url.password ||
      url.query || url.fragment || !allowedPath || !url.URL) return fail(env, "Invalid experimental HLS source");
  // Install without autoplay; the existing UI decides when to start.
  [player replaceCurrentItemWithPlayerItem:makeItem(url.URL)];
  return empty(env);
}
#endif

// The URL comes exclusively from the main-process resolver, never from IPC.
// HLS itself can refer to other resources and AVPlayer follows those network
// requests; host-checking the initial manifest alone is not a network sandbox.
static napi_value loadHls(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  if (argc != 1 || napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok || length == 0 || length > 16000) return fail(env, "Invalid HLS source");
  std::string value(length + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], value.data(), value.size(), &length);
  value.resize(length);
  NSString *raw = [NSString stringWithUTF8String:value.c_str()];
  NSURLComponents *components = raw ? [NSURLComponents componentsWithString:raw] : nil;
  NSString *host = components.host.lowercaseString;
  NSString *path = components.percentEncodedPath;
  bool trustedHost = [host isEqualToString:@"googlevideo.com"] || [host hasSuffix:@".googlevideo.com"];
  bool trustedPath = [path hasPrefix:@"/api/manifest/hls_playlist/"] || [path hasPrefix:@"/api/manifest/hls_variant/"];
  if (!components || ![components.scheme.lowercaseString isEqualToString:@"https"] || !trustedHost || !trustedPath ||
      components.port || components.user || components.password || components.fragment || !components.URL) {
    return fail(env, "Invalid HLS source");
  }
  // Match the browser-like HLS headers used by SmartTubeIOS's primary HLS
  // player. Do not send account credentials or log the manifest URL.
  NSDictionary *headers = @{
    @"User-Agent": @"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    @"Origin": @"https://www.youtube.com",
    @"Referer": @"https://www.youtube.com/"
  };
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:components.URL options:@{ @"AVURLAssetHTTPHeaderFieldsKey": headers }];
  [player replaceCurrentItemWithPlayerItem:[AVPlayerItem playerItemWithAsset:asset]];
  videoOutput = nil;
  return empty(env);
}

static napi_value snapshot(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  napi_value result, status, seconds, rate, duration, volume, muted;
  napi_create_object(env, &result);
  napi_create_int32(env, static_cast<int32_t>(player.currentItem.status), &status);
  const double current = CMTimeGetSeconds(player.currentTime);
  const double length = CMTimeGetSeconds(player.currentItem.duration);
  napi_create_double(env, std::isfinite(current) ? current : 0, &seconds);
  napi_create_double(env, std::isfinite(length) && length >= 0 ? length : 0, &duration);
  napi_create_double(env, player.rate, &rate);
  napi_create_double(env, player.volume, &volume);
  napi_get_boolean(env, player.muted, &muted);
  napi_set_named_property(env, result, "status", status);
  napi_set_named_property(env, result, "seconds", seconds);
  napi_set_named_property(env, result, "duration", duration);
  napi_set_named_property(env, result, "rate", rate);
  napi_set_named_property(env, result, "volume", volume);
  napi_set_named_property(env, result, "muted", muted);
  return result;
}

#if defined(MACTUBE_NATIVE_TEST)
// Confirms decoded frames are available; this does not prove the view is
// visibly composited or that audio is audible.
static napi_value hasDecodedFrame(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player || !videoOutput) return fail(env, "Native player not attached");
  CMTime time = player.currentTime;
  bool hasFrame = false;
  if ([videoOutput hasNewPixelBufferForItemTime:time]) {
    CVPixelBufferRef buffer = [videoOutput copyPixelBufferForItemTime:time itemTimeForDisplay:nullptr];
    if (buffer) {
      hasFrame = CVPixelBufferGetWidth(buffer) > 0 && CVPixelBufferGetHeight(buffer) > 0;
      CVPixelBufferRelease(buffer);
    }
  }
  napi_value result; napi_get_boolean(env, hasFrame, &result); return result;
}

#endif // MACTUBE_NATIVE_TEST

static napi_value seek(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  double seconds = 0;
  if (!player || argc != 1 || napi_get_value_double(env, argv[0], &seconds) != napi_ok || !std::isfinite(seconds) || seconds < 0) return fail(env, "Invalid seek");
  [player seekToTime:CMTimeMakeWithSeconds(seconds, 600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero];
  return empty(env);
}
static napi_value play(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  [player play]; return empty(env);
}
static napi_value pause(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  [player pause]; return empty(env);
}
static napi_value setVolume(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  double volume = 0;
  if (!player || argc != 1 || napi_get_value_double(env, argv[0], &volume) != napi_ok || !std::isfinite(volume) || volume < 0 || volume > 1) return fail(env, "Invalid volume");
  player.volume = (float)volume;
  return empty(env);
}
static napi_value setMuted(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool muted = false;
  if (!player || argc != 1 || napi_get_value_bool(env, argv[0], &muted) != napi_ok) return fail(env, "Invalid mute state");
  player.muted = muted;
  return empty(env);
}
static napi_value destroy(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  destroyPlayer(); return empty(env);
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    { "attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "setFrame", nullptr, setFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
#if defined(MACTUBE_NATIVE_TEST)
    { "loadFile", nullptr, loadFile, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadLocalHls", nullptr, loadLocalHls, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "hasDecodedFrame", nullptr, hasDecodedFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
#if defined(MACTUBE_HLS_PROXY_TEST)
    { "loadFixtureProxy", nullptr, loadFixtureProxy, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "fixtureProxyStats", nullptr, fixtureProxyStats, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "fixturePlayerErrors", nullptr, fixturePlayerErrors, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "fixtureProxyTrace", nullptr, fixtureProxyTrace, nullptr, nullptr, nullptr, napi_default, nullptr },
#endif
#endif
#if defined(MACTUBE_HLS_LOOPBACK_EXPERIMENT)
    { "loadExperimentalLoopback", nullptr, loadExperimentalLoopback, nullptr, nullptr, nullptr, napi_default, nullptr },
#endif
    { "loadHls", nullptr, loadHls, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "seek", nullptr, seek, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "play", nullptr, play, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "pause", nullptr, pause, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "setVolume", nullptr, setVolume, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "setMuted", nullptr, setMuted, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "destroy", nullptr, destroy, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
