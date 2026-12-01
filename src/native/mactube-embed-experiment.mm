// Unshipped WKWebView embed experiment. Only a dedicated, explicitly marked
// test app may compile/load this addon. No renderer receives this addon, native
// handle, wrapper URL, rules or credentials. A WKContentRuleList is a partial
// defense, not a complete network sandbox or proof of YouTube compatibility.
#if !defined(MACTUBE_EMBED_EXPERIMENT)
#error This addon requires an explicit experimental build
#endif
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <node_api.h>
#include <cmath>
#include <string>

@interface MTEmbedExperiment : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, strong) WKWebView *view;
@property(nonatomic, strong) WKWebsiteDataStore *dataStore;
@property(nonatomic, strong) WKContentRuleListStore *ruleStore;
@property(nonatomic, strong) NSURL *ruleDir;
@property(nonatomic, copy) NSString *ruleID;
@property(nonatomic, strong) NSURL *wrapper;
@property(nonatomic, copy) NSString *status;
@property(nonatomic) NSUInteger generation;
#if defined(MACTUBE_EMBED_LOCAL_TEST)
@property(nonatomic) NSInteger fixturePort;
#endif
- (BOOL)attach:(NSView *)parent;
- (BOOL)frameX:(double)x y:(double)y width:(double)width height:(double)height;
- (void)load:(NSURL *)url rules:(NSString *)rules;
- (void)destroy;
@end

@implementation MTEmbedExperiment
- (instancetype)init { if ((self = [super init])) _status = @"idle"; return self; }
- (void)destroy {
  self.generation++;
  [self.view stopLoading];
  self.view.navigationDelegate = nil; self.view.UIDelegate = nil;
  [self.view removeFromSuperview];
  self.view = nil; self.dataStore = nil; self.wrapper = nil;
  WKContentRuleListStore *store = self.ruleStore;
  NSURL *dir = self.ruleDir; NSString *identifier = self.ruleID;
  self.ruleStore = nil; self.ruleDir = nil; self.ruleID = nil;
  if (store && identifier) [store removeContentRuleListForIdentifier:identifier completionHandler:^(__unused NSError *error) {
    [[NSFileManager defaultManager] removeItemAtURL:dir error:nil];
  }];
  self.status = @"idle";
}
- (BOOL)attach:(NSView *)parent {
  [self destroy];
  self.dataStore = [WKWebsiteDataStore nonPersistentDataStore];
  if (!self.dataStore) return NO;
  WKWebViewConfiguration *config = [WKWebViewConfiguration new];
  config.websiteDataStore = self.dataStore;
  // No script-message handlers, account credentials, browser cookie store or
  // page scripts are installed. The user starts playback in the embed itself.
#if defined(MACTUBE_EMBED_LOCAL_TEST)
  config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone; // Synthetic fixture only.
#else
  config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
#endif
  self.view = [[WKWebView alloc] initWithFrame:parent.bounds configuration:config];
  self.view.navigationDelegate = self; self.view.UIDelegate = self;
  self.view.customUserAgent = @"Mozilla/5.0 (SMART-TV; Linux; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/2.1 Chrome/56.0.2924.0 TV Safari/537.36";
  self.view.hidden = YES;
  [parent addSubview:self.view positioned:NSWindowAbove relativeTo:nil];
  self.status = @"attached";
  return self.view.superview == parent;
}
- (BOOL)frameX:(double)x y:(double)y width:(double)width height:(double)height {
  NSView *parent = self.view.superview;
  if (!parent) return NO;
  NSRect bounds = parent.bounds;
  NSRect target = NSMakeRect(NSMinX(bounds) + x, parent.isFlipped ? NSMinY(bounds) + y : NSMaxY(bounds) - y - height, width, height);
  self.view.hidden = !NSContainsRect(bounds, target);
  if (!self.view.hidden) self.view.frame = target;
  return !self.view.hidden;
}
- (void)load:(NSURL *)url rules:(NSString *)rules {
  self.status = @"preparing"; self.wrapper = url;
  NSUInteger generation = self.generation;
  NSString *identifier = [NSString stringWithFormat:@"mactube-embed-experiment-%@", NSUUID.UUID.UUIDString];
  NSURL *directory = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:identifier] isDirectory:YES];
  BOOL made = [[NSFileManager defaultManager] createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil];
  WKContentRuleListStore *store = made ? [WKContentRuleListStore storeWithURL:directory] : nil;
  if (!store) { self.status = @"failed"; return; }
  [store compileContentRuleListForIdentifier:identifier encodedContentRuleList:rules completionHandler:^(WKContentRuleList *list, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (self.generation != generation || ![self.status isEqualToString:@"preparing"] || error || !list) {
        if (self.generation == generation && [self.status isEqualToString:@"preparing"]) self.status = @"failed";
        [store removeContentRuleListForIdentifier:identifier completionHandler:^(__unused NSError *removeError) {
          [[NSFileManager defaultManager] removeItemAtURL:directory error:nil];
        }];
        return;
      }
      self.ruleStore = store; self.ruleDir = directory; self.ruleID = identifier;
      [self.view.configuration.userContentController addContentRuleList:list];
      self.status = @"loading";
      [self.view loadRequest:[NSURLRequest requestWithURL:url]];
    });
  }];
}
- (BOOL)allowedSubframe:(NSURL *)raw {
  NSURLComponents *url = raw ? [NSURLComponents componentsWithURL:raw resolvingAgainstBaseURL:NO] : nil;
  if (!url || url.user || url.password || url.port || url.fragment) {
#if defined(MACTUBE_EMBED_LOCAL_TEST)
    if (url && [url.scheme isEqualToString:@"http"] && [url.host isEqualToString:@"127.0.0.1"] &&
        url.port.integerValue == self.fixturePort && !url.user && !url.password && !url.fragment && [url.path isEqualToString:@"/embed"]) return YES;
#endif
    return NO;
  }
  if (![url.scheme.lowercaseString isEqualToString:@"https"] || ![url.host.lowercaseString isEqualToString:@"www.youtube.com"]) return NO;
  return [url.percentEncodedPath rangeOfString:@"^/embed/[A-Za-z0-9_-]{11}$" options:NSRegularExpressionSearch].location != NSNotFound;
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  if (webView != self.view || !action.targetFrame) { decisionHandler(WKNavigationActionPolicyCancel); return; }
  NSURL *url = action.request.URL;
  BOOL allowed = action.targetFrame.isMainFrame ? [url.absoluteString isEqualToString:self.wrapper.absoluteString] : [self allowedSubframe:url];
  decisionHandler(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response decisionHandler:(void (^)(WKNavigationResponsePolicy))decisionHandler {
  NSURL *url = response.response.URL;
  BOOL allowed = webView == self.view && (response.isForMainFrame ? [url.absoluteString isEqualToString:self.wrapper.absoluteString] : [self allowedSubframe:url]);
  decisionHandler(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  // This is only wrapper navigation, not evidence the embedded video played.
  if (webView == self.view && [self.status isEqualToString:@"loading"]) self.status = @"loaded";
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  if (webView == self.view && [self.status isEqualToString:@"loading"]) self.status = @"failed";
}
@end

static MTEmbedExperiment *experiment;
static napi_value fail(napi_env env, const char *s) { napi_throw_error(env, nullptr, s); return nullptr; }
static bool mainThread(napi_env env) { if ([NSThread isMainThread]) return true; napi_throw_error(env, nullptr, "Main thread required"); return false; }
static napi_value empty(napi_env env) { napi_value v; napi_get_undefined(env, &v); return v; }
static NSString *readString(napi_env env, napi_value value, size_t max) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || !length || length > max) return nil;
  std::string text(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, text.data(), text.size(), &length) != napi_ok) return nil;
  text.resize(length);
  if (text.find('\0') != std::string::npos) return nil;
  return [NSString stringWithUTF8String:text.c_str()];
}
static napi_value attach(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 1; napi_value args[1]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  bool isBuffer = false; void *bytes = nullptr; size_t length = 0;
  if (argc != 1 || napi_is_buffer(env, args[0], &isBuffer) != napi_ok || !isBuffer || napi_get_buffer_info(env, args[0], &bytes, &length) != napi_ok || length != sizeof(void *)) return fail(env, "Invalid native handle");
  NSView *parent = (__bridge NSView *)(*static_cast<void **>(bytes));
  if (!parent || ![parent isKindOfClass:[NSView class]] || ![experiment attach:parent]) return fail(env, "Native view unavailable");
  napi_value result; napi_get_boolean(env, true, &result); return result;
}
static napi_value setFrame(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 4; napi_value args[4]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr); double values[4];
  if (argc != 4 || !experiment.view) return fail(env, "Invalid frame");
  for (int i = 0; i < 4; i++) if (napi_get_value_double(env, args[i], &values[i]) != napi_ok || !std::isfinite(values[i]) || std::abs(values[i]) > 100000) return fail(env, "Invalid frame");
  if (values[2] <= 0 || values[3] <= 0) return fail(env, "Invalid frame");
  napi_value visible; napi_get_boolean(env, [experiment frameX:values[0] y:values[1] width:values[2] height:values[3]], &visible); return visible;
}
static napi_value loadWrapper(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  size_t argc = 3; napi_value args[3]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
#if defined(MACTUBE_EMBED_LOCAL_TEST)
  double fixturePort = 0;
  if (argc != 3 || napi_get_value_double(env, args[2], &fixturePort) != napi_ok || !std::isfinite(fixturePort) || std::floor(fixturePort) != fixturePort || fixturePort < 1 || fixturePort > 65535) return fail(env, "Invalid fixture");
  experiment.fixturePort = (NSInteger)fixturePort;
#else
  if (argc != 2) return fail(env, "Invalid embed source");
#endif
  if (![experiment.status isEqualToString:@"attached"]) return fail(env, "Invalid embed state");
  NSString *raw = readString(env, args[0], 256), *rules = readString(env, args[1], 16384);
  NSURLComponents *url = raw ? [NSURLComponents componentsWithString:raw] : nil;
  BOOL path = [url.percentEncodedPath rangeOfString:@"^/v1/[a-f0-9]{32}/index\\.html$" options:NSRegularExpressionSearch].location != NSNotFound;
  if (!url || ![url.scheme isEqualToString:@"http"] || ![url.host isEqualToString:@"127.0.0.1"] || !url.port || url.port.integerValue < 1 || url.port.integerValue > 65535 ||
      url.user || url.password || url.query || url.fragment || !path || !url.URL || !rules) return fail(env, "Invalid embed source");
  [experiment load:url.URL rules:rules]; return empty(env);
}
static napi_value snapshot(napi_env env, napi_callback_info info) {
  if (!mainThread(env)) return nullptr;
  napi_value v; napi_create_string_utf8(env, experiment.status.UTF8String, NAPI_AUTO_LENGTH, &v); return v;
}
static napi_value destroy(napi_env env, napi_callback_info info) { if (!mainThread(env)) return nullptr; [experiment destroy]; return empty(env); }
static napi_value init(napi_env env, napi_value exports) {
  experiment = [MTEmbedExperiment new];
  napi_property_descriptor props[] = {
    { "attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "setFrame", nullptr, setFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "loadWrapper", nullptr, loadWrapper, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "destroy", nullptr, destroy, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props); return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
