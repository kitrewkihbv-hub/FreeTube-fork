// Offline integration probe only; not included in the shipped MacTube app.
// Exercises an AVPlayerView attached to Electron's native content NSView.
// This is not the SmartTubeIOS source resolver and does not contact YouTube.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <CoreVideo/CoreVideo.h>
#include <node_api.h>
#include <cmath>
#include <string>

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
  view.controlsStyle = AVPlayerViewControlsStyleFloating;
  player = [[AVPlayer alloc] init];
  player.muted = YES;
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
  [player replaceCurrentItemWithPlayerItem:makeItem(url.URL)];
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
    { "setFrame", nullptr, setFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadFile", nullptr, loadFile, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadLocalHls", nullptr, loadLocalHls, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "hasDecodedFrame", nullptr, hasDecodedFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "seek", nullptr, seek, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "pause", nullptr, pause, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "destroy", nullptr, destroy, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
