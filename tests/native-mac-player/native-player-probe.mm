// Offline integration probe only; not included in the shipped MacTube app.
// Exercises an AVPlayerView attached to Electron's native content NSView.
// This is not the SmartTubeIOS source resolver and does not contact YouTube.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#include <node_api.h>
#include <cmath>
#include <string>

static AVPlayerView *view = nil;
static AVPlayer *player = nil;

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
  [view removeFromSuperview];
  view.player = nil;
  view = nil;
  player = nil;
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
  view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  view.controlsStyle = AVPlayerViewControlsStyleFloating;
  player = [[AVPlayer alloc] init];
  player.muted = YES;
  view.player = player;
  [parent addSubview:view positioned:NSWindowAbove relativeTo:nil];
  napi_value result; napi_get_boolean(env, view.superview == parent, &result); return result;
}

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
  AVPlayerItem *item = [AVPlayerItem playerItemWithURL:[NSURL fileURLWithPath:file]];
  [player replaceCurrentItemWithPlayerItem:item];
  [player play];
  return empty(env);
}

// Test-only loopback source. Production must have a separate, restrictive URL
// policy and must never expose this API to an untrusted renderer.
static napi_value loadLocalHls(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t length = 0;
  if (argc != 1 || napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length) != napi_ok || length == 0 || length > 2048) return fail(env, "Expected loopback HLS URL");
  std::string value(length + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], value.data(), value.size(), &length);
  value.resize(length);
  NSString *raw = [NSString stringWithUTF8String:value.c_str()];
  NSURLComponents *url = raw ? [NSURLComponents componentsWithString:raw] : nil;
  if (!url || ![url.scheme isEqualToString:@"http"] || ![url.host isEqualToString:@"127.0.0.1"] ||
      ![url.path isEqualToString:@"/fixture.m3u8"] || !url.port || url.user || url.password || url.query || url.fragment) {
    return fail(env, "Untrusted test HLS URL");
  }
  [player replaceCurrentItemWithPlayerItem:[AVPlayerItem playerItemWithURL:url.URL]];
  [player play];
  return empty(env);
}

static napi_value snapshot(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  if (!player) return fail(env, "Native player not attached");
  napi_value result, status, seconds, rate;
  napi_create_object(env, &result);
  napi_create_int32(env, static_cast<int32_t>(player.currentItem.status), &status);
  const double current = CMTimeGetSeconds(player.currentTime);
  napi_create_double(env, std::isfinite(current) ? current : 0, &seconds);
  napi_create_double(env, player.rate, &rate);
  napi_set_named_property(env, result, "status", status);
  napi_set_named_property(env, result, "seconds", seconds);
  napi_set_named_property(env, result, "rate", rate);
  return result;
}

static napi_value seek(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  double seconds = 0;
  if (!player || argc != 1 || napi_get_value_double(env, argv[0], &seconds) != napi_ok || !std::isfinite(seconds) || seconds < 0) return fail(env, "Invalid seek");
  [player seekToTime:CMTimeMakeWithSeconds(seconds, 600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero];
  return empty(env);
}
static napi_value pause(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  [player pause]; return empty(env);
}
static napi_value destroy(napi_env env, napi_callback_info) {
  if (!mainThread(env)) return nullptr;
  destroyPlayer(); return empty(env);
}

static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    { "attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadFile", nullptr, loadFile, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadLocalHls", nullptr, loadLocalHls, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "seek", nullptr, seek, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "pause", nullptr, pause, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "destroy", nullptr, destroy, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
