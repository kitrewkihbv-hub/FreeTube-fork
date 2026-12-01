// Offline-only prototype of the WebKit extraction boundary. Not compiled or
// packaged by production builds. No account, proof token or HLS proxy support.
// SmartTubeIOS extractor concepts: GPL-3.0, revision 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce.
#if !defined(MACTUBE_WEBKIT_TEST)
#error This prototype is restricted to offline test builds
#endif
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <node_api.h>
#include <string>
#include "webkit-hls-interceptor.h"

static bool validID(NSString *value) {
  if (![value isKindOfClass:[NSString class]] || value.length != 11) return false;
  NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"];
  return [value rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}
static bool validPlayerID(NSString *value) {
  if (![value isKindOfClass:[NSString class]] || value.length < 8 || value.length > 16) return false;
  NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"];
  return [value rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}
static bool validManifest(NSString *value) {
  if (![value isKindOfClass:[NSString class]] || value.length == 0 || value.length > 16000) return false;
  NSURLComponents *url = [NSURLComponents componentsWithString:value];
  NSString *host = url.host.lowercaseString;
  NSString *path = url.percentEncodedPath;
  return url && [url.scheme.lowercaseString isEqualToString:@"https"] &&
    ([host isEqualToString:@"googlevideo.com"] || [host hasSuffix:@".googlevideo.com"]) &&
    ([path hasPrefix:@"/api/manifest/hls_playlist/"] || [path hasPrefix:@"/api/manifest/hls_variant/"]) &&
    !url.user && !url.password && !url.port && !url.fragment && url.URL;
}

@interface MacTubeWebKitProbe : NSObject <WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) WKWebsiteDataStore *store;
@property(nonatomic, copy) NSString *videoId;
@property(nonatomic, copy) NSString *manifest;
@property(nonatomic, copy) NSString *playerId;
@property(nonatomic, copy) NSString *status;
@property(nonatomic) NSInteger port;
@property(nonatomic) NSUInteger generation;
- (BOOL)start:(NSString *)videoId fixture:(NSString *)fixture;
- (void)stop;
@end

@implementation MacTubeWebKitProbe
- (instancetype)init {
  if ((self = [super init])) { _status = @"idle"; _store = [WKWebsiteDataStore nonPersistentDataStore]; }
  return self;
}
- (BOOL)validPage:(NSURL *)url {
  NSURLComponents *parts = url ? [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO] : nil;
  if (!parts || ![parts.scheme isEqualToString:@"http"] || ![parts.host isEqualToString:@"127.0.0.1"] ||
      parts.port.integerValue != self.port || ![parts.path isEqualToString:@"/watch"] ||
      parts.user || parts.password || parts.fragment) return NO;
  NSUInteger count = 0;
  for (NSURLQueryItem *item in parts.queryItems) {
    if ([item.name isEqualToString:@"v"]) { if (![item.value isEqualToString:self.videoId]) return NO; count++; }
  }
  return count == 1;
}
- (void)stop {
  self.generation++;
  [self.webView stopLoading];
  [self.webView.configuration.userContentController removeScriptMessageHandlerForName:@"mactubeHls"];
  self.webView.navigationDelegate = nil;
  self.webView = nil;
  self.videoId = nil;
  self.manifest = nil;
  self.playerId = nil;
  self.status = @"idle";
}
- (BOOL)start:(NSString *)videoId fixture:(NSString *)fixture {
  if (!validID(videoId) || ![fixture isKindOfClass:[NSString class]] || fixture.length > 2048) return NO;
  NSURLComponents *parts = [NSURLComponents componentsWithString:fixture];
  if (!parts || ![parts.scheme isEqualToString:@"http"] || ![parts.host isEqualToString:@"127.0.0.1"] ||
      !parts.port || parts.port.integerValue < 1 || parts.port.integerValue > 65535 ||
      ![parts.path isEqualToString:@"/watch"] || parts.user || parts.password || parts.fragment) return NO;
  [self stop];
  self.videoId = videoId;
  self.port = parts.port.integerValue;
  if (![self validPage:parts.URL]) { [self stop]; return NO; }
  self.status = @"waiting";
  WKUserContentController *controller = [[WKUserContentController alloc] init];
  [controller addScriptMessageHandler:self name:@"mactubeHls"];
  NSString *source = [NSString stringWithUTF8String:kWebKitHlsInterceptor];
  [controller addUserScript:[[WKUserScript alloc] initWithSource:source injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
  WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
  config.userContentController = controller;
  config.websiteDataStore = self.store;
  WKWebView *wv = [[WKWebView alloc] initWithFrame:NSMakeRect(-1, -1, 1, 1) configuration:config];
  self.webView = wv;
  wv.navigationDelegate = self;
  [wv loadRequest:[NSURLRequest requestWithURL:parts.URL]];
  NSUInteger generation = self.generation;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    if (self.generation == generation && [self.status isEqualToString:@"waiting"]) {
      [self.webView stopLoading];
      self.status = @"timeout";
    }
  });
  return YES;
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  if (webView != self.webView || !action.targetFrame || (action.targetFrame.isMainFrame && ![self validPage:action.request.URL])) {
    decisionHandler(WKNavigationActionPolicyCancel);
    return;
  }
  decisionHandler(WKNavigationActionPolicyAllow);
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  if (webView == self.webView && [self.status isEqualToString:@"waiting"]) self.status = @"navigation-failed";
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
  if (message.webView != self.webView || !message.frameInfo.isMainFrame ||
      ![message.name isEqualToString:@"mactubeHls"] || ![self.status isEqualToString:@"waiting"] ||
      ![self validPage:message.frameInfo.request.URL]) return;
  WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
  if (![origin.protocol isEqualToString:@"http"] || ![origin.host isEqualToString:@"127.0.0.1"] || origin.port != self.port) return;
  if (![message.body isKindOfClass:[NSDictionary class]]) return;
  NSDictionary *body = (NSDictionary *)message.body;
  if (![body[@"videoId"] isKindOfClass:[NSString class]] || ![body[@"videoId"] isEqualToString:self.videoId] || !validManifest(body[@"manifestUrl"])) return;
  self.manifest = body[@"manifestUrl"];
  self.playerId = validPlayerID(body[@"playerId"]) ? body[@"playerId"] : nil;
  self.status = @"found";
}
@end

static MacTubeWebKitProbe *probe;
static napi_value failure(napi_env env, const char *message) { napi_throw_error(env, nullptr, message); return nullptr; }
static bool checkThread(napi_env env) { if ([NSThread isMainThread]) return true; napi_throw_error(env, nullptr, "Main thread required"); return false; }
static napi_value undefined(napi_env env) { napi_value value; napi_get_undefined(env, &value); return value; }
static NSString *readString(napi_env env, napi_value value, size_t max) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || !length || length > max) return nil;
  std::string text(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, text.data(), text.size(), &length) != napi_ok) return nil;
  text.resize(length);
  if (text.find('\0') != std::string::npos) return nil;
  return [NSString stringWithUTF8String:text.c_str()];
}
static napi_value start(napi_env env, napi_callback_info info) {
  if (!checkThread(env)) return nullptr;
  size_t argc = 2; napi_value argv[2]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc != 2 || ![probe start:readString(env, argv[0], 11) fixture:readString(env, argv[1], 2048)]) return failure(env, "Invalid offline fixture");
  return undefined(env);
}
static napi_value stop(napi_env env, napi_callback_info) { if (!checkThread(env)) return nullptr; [probe stop]; return undefined(env); }
static napi_value snapshot(napi_env env, napi_callback_info) {
  if (!checkThread(env)) return nullptr;
  napi_value result, status; napi_create_object(env, &result);
  napi_create_string_utf8(env, probe.status.UTF8String, NAPI_AUTO_LENGTH, &status);
  napi_set_named_property(env, result, "status", status);
  if ([probe.status isEqualToString:@"found"] && probe.manifest) {
    napi_value manifest; napi_create_string_utf8(env, probe.manifest.UTF8String, NAPI_AUTO_LENGTH, &manifest);
    napi_set_named_property(env, result, "manifestUrl", manifest);
    if (probe.playerId) {
      napi_value playerId; napi_create_string_utf8(env, probe.playerId.UTF8String, NAPI_AUTO_LENGTH, &playerId);
      napi_set_named_property(env, result, "playerId", playerId);
    }
  }
  return result;
}
static napi_value init(napi_env env, napi_value exports) {
  probe = [[MacTubeWebKitProbe alloc] init];
  napi_property_descriptor properties[] = {
    { "start", nullptr, start, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "stop", nullptr, stop, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
