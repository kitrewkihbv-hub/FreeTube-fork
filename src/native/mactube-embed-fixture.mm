// Offline-only visible WKWebView embed surface experiment. This is NOT a
// YouTube player, an app integration, or a production network sandbox. The
// only permitted destinations are two explicitly supplied loopback fixture ports.
#if !defined(MACTUBE_EMBED_FIXTURE_TEST)
#error This addon is restricted to offline fixture builds
#endif
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <node_api.h>
#include <cmath>
#include <string>

@interface MTEmbedFixture : NSObject <WKNavigationDelegate, WKScriptMessageHandler>
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) WKWebsiteDataStore *dataStore;
@property(nonatomic, strong) WKContentRuleListStore *ruleStore;
@property(nonatomic, strong) NSURL *ruleDir;
@property(nonatomic, copy) NSString *ruleID;
@property(nonatomic, copy) NSString *status;
@property(nonatomic) NSInteger port;
@property(nonatomic) NSInteger embedPort;
@property(nonatomic, copy) NSString *wrapperPath;
@property(nonatomic) NSUInteger generation;
- (BOOL)attach:(NSView *)parent;
- (void)compileCandidate:(NSString *)json;
- (void)start:(NSInteger)port embedPort:(NSInteger)embedPort path:(NSString *)path;
- (BOOL)frameX:(double)x y:(double)y width:(double)width height:(double)height;
- (void)destroy;
@end

@implementation MTEmbedFixture
- (instancetype)init { if ((self = [super init])) _status = @"idle"; return self; }
- (void)destroy {
  self.generation++;
  [self.webView stopLoading];
  [self.webView.configuration.userContentController removeScriptMessageHandlerForName:@"fixture"];
  self.webView.navigationDelegate = nil;
  [self.webView removeFromSuperview];
  self.webView = nil; self.dataStore = nil;
  WKContentRuleListStore *store = self.ruleStore;
  NSURL *dir = self.ruleDir;
  NSString *identifier = self.ruleID;
  self.ruleStore = nil; self.ruleDir = nil; self.ruleID = nil;
  if (store && identifier) [store removeContentRuleListForIdentifier:identifier completionHandler:^(__unused NSError *error) {
    [[NSFileManager defaultManager] removeItemAtURL:dir error:nil];
  }];
  self.port = 0; self.embedPort = 0; self.wrapperPath = nil;
  self.status = @"idle";
}
- (void)compileCandidate:(NSString *)json {
  if (![self.status isEqualToString:@"idle"]) return;
  self.status = @"candidate-compiling";
  NSUInteger generation = self.generation;
  NSString *identifier = [NSString stringWithFormat:@"mactube-policy-fixture-%@", NSUUID.UUID.UUIDString];
  NSURL *directory = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:identifier] isDirectory:YES];
  BOOL made = [[NSFileManager defaultManager] createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil];
  WKContentRuleListStore *store = made ? [WKContentRuleListStore storeWithURL:directory] : nil;
  if (!store) { [[NSFileManager defaultManager] removeItemAtURL:directory error:nil]; self.status = @"candidate-failed"; return; }
  [store compileContentRuleListForIdentifier:identifier encodedContentRuleList:json completionHandler:^(WKContentRuleList *list, NSError *error) {
    [store removeContentRuleListForIdentifier:identifier completionHandler:^(NSError *removeError) {
      BOOL removed = [[NSFileManager defaultManager] removeItemAtURL:directory error:nil];
      dispatch_async(dispatch_get_main_queue(), ^{
        if (self.generation == generation && [self.status isEqualToString:@"candidate-compiling"]) {
          self.status = list && !error && !removeError && removed ? @"candidate-ready" : @"candidate-failed";
        }
      });
    }];
  }];
}
- (BOOL)attach:(NSView *)parent {
  [self destroy];
  self.dataStore = [WKWebsiteDataStore nonPersistentDataStore];
  if (!self.dataStore) return NO;
  WKUserContentController *controller = [WKUserContentController new];
  [controller addScriptMessageHandler:self name:@"fixture"];
  WKWebViewConfiguration *config = [WKWebViewConfiguration new];
  config.websiteDataStore = self.dataStore;
  config.userContentController = controller;
  config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
  self.webView = [[WKWebView alloc] initWithFrame:parent.bounds configuration:config];
  self.webView.navigationDelegate = self;
  self.webView.hidden = YES;
  [parent addSubview:self.webView positioned:NSWindowAbove relativeTo:nil];
  self.status = @"attached";
  return self.webView.superview == parent;
}
- (BOOL)frameX:(double)x y:(double)y width:(double)width height:(double)height {
  NSView *parent = self.webView.superview;
  if (!parent) return NO;
  NSRect bounds = parent.bounds;
  NSRect target = NSMakeRect(NSMinX(bounds) + x, parent.isFlipped ? NSMinY(bounds) + y : NSMaxY(bounds) - y - height, width, height);
  self.webView.hidden = !NSContainsRect(bounds, target);
  if (!self.webView.hidden) self.webView.frame = target;
  return !self.webView.hidden;
}
- (void)start:(NSInteger)port embedPort:(NSInteger)embedPort path:(NSString *)path {
  if (![self.status isEqualToString:@"attached"]) return;
  self.status = @"preparing";
  self.port = port; self.embedPort = embedPort; self.wrapperPath = path;
  NSUInteger generation = self.generation;
  NSString *identifier = [NSString stringWithFormat:@"mactube-embed-fixture-%@", NSUUID.UUID.UUIDString];
  NSURL *directory = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:identifier] isDirectory:YES];
  NSString *filter = [NSString stringWithFormat:@"^http://127[.]0[.]0[.]1:%ld/", (long)port];
  NSString *embedFilter = [NSString stringWithFormat:@"^http://127[.]0[.]0[.]1:%ld/", (long)embedPort];
  NSArray *rules = @[
    @{ @"trigger": @{ @"url-filter": @".*" }, @"action": @{ @"type": @"block" } },
    @{ @"trigger": @{ @"url-filter": filter }, @"action": @{ @"type": @"ignore-previous-rules" } },
    @{ @"trigger": @{ @"url-filter": embedFilter }, @"action": @{ @"type": @"ignore-previous-rules" } }
  ];
  NSData *data = [NSJSONSerialization dataWithJSONObject:rules options:0 error:nil];
  NSString *json = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
  BOOL made = [[NSFileManager defaultManager] createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:nil];
  WKContentRuleListStore *store = made ? [WKContentRuleListStore storeWithURL:directory] : nil;
  if (!json || !store) {
    [[NSFileManager defaultManager] removeItemAtURL:directory error:nil];
    self.status = @"policy-failed"; return;
  }
  [store compileContentRuleListForIdentifier:identifier encodedContentRuleList:json completionHandler:^(WKContentRuleList *list, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (self.generation != generation || ![self.status isEqualToString:@"preparing"] || error || !list) {
        if (self.generation == generation && [self.status isEqualToString:@"preparing"]) self.status = @"policy-failed";
        [store removeContentRuleListForIdentifier:identifier completionHandler:^(__unused NSError *removeError) {
          [[NSFileManager defaultManager] removeItemAtURL:directory error:nil];
        }];
        return;
      }
      self.ruleStore = store; self.ruleDir = directory; self.ruleID = identifier;
      [self.webView.configuration.userContentController addContentRuleList:list];
      self.status = @"loading";
      NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld%@", (long)port, path]];
      [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
    });
  }];
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  NSURLComponents *url = action.request.URL ? [NSURLComponents componentsWithURL:action.request.URL resolvingAgainstBaseURL:NO] : nil;
  NSInteger expectedPort = action.targetFrame.isMainFrame ? self.port : self.embedPort;
  BOOL origin = webView == self.webView && action.targetFrame && url && [url.scheme isEqualToString:@"http"] &&
    [url.host isEqualToString:@"127.0.0.1"] && url.port.integerValue == expectedPort && !url.user && !url.password && !url.query && !url.fragment;
  BOOL path = action.targetFrame.isMainFrame ? [url.path isEqualToString:self.wrapperPath] : [url.path isEqualToString:@"/embed"];
  decisionHandler(origin && path ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  if (webView == self.webView && [self.status isEqualToString:@"loading"]) self.status = @"navigation-failed";
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
  NSURLComponents *url = message.frameInfo.request.URL ? [NSURLComponents componentsWithURL:message.frameInfo.request.URL resolvingAgainstBaseURL:NO] : nil;
  WKSecurityOrigin *origin = message.frameInfo.securityOrigin;
  if (message.webView != self.webView || message.frameInfo.isMainFrame || ![message.name isEqualToString:@"fixture"] ||
      ![origin.protocol isEqualToString:@"http"] || ![origin.host isEqualToString:@"127.0.0.1"] || origin.port != self.embedPort ||
      ![url.path isEqualToString:@"/embed"] || ![message.body isKindOfClass:[NSString class]]) return;
  if ([message.body isEqualToString:@"playing"]) self.status = @"playing";
  else if ([message.body isEqualToString:@"paused"] && [self.status isEqualToString:@"playing"]) self.status = @"paused";
}
@end

static MTEmbedFixture *fixture;
static napi_value error(napi_env env, const char *s) { napi_throw_error(env, nullptr, s); return nullptr; }
static bool thread(napi_env env) { if ([NSThread isMainThread]) return true; napi_throw_error(env, nullptr, "Main thread required"); return false; }
static napi_value done(napi_env env) { napi_value v; napi_get_undefined(env, &v); return v; }
static napi_value attach(napi_env env, napi_callback_info info) {
  if (!thread(env)) return nullptr;
  size_t argc = 1; napi_value args[1]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  bool isBuffer = false; void *bytes = nullptr; size_t length = 0;
  if (argc != 1 || napi_is_buffer(env, args[0], &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, args[0], &bytes, &length) != napi_ok || length != sizeof(void *)) return error(env, "Invalid native handle");
  NSView *parent = (__bridge NSView *)(*static_cast<void **>(bytes));
  if (!parent || ![parent isKindOfClass:[NSView class]] || ![fixture attach:parent]) return error(env, "Native view unavailable");
  return done(env);
}
static napi_value compileCandidate(napi_env env, napi_callback_info info) {
  if (!thread(env)) return nullptr;
  size_t argc = 1; napi_value args[1]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  size_t length = 0;
  if (argc != 1 || ![fixture.status isEqualToString:@"idle"] || napi_get_value_string_utf8(env, args[0], nullptr, 0, &length) != napi_ok || !length || length > 16384) return error(env, "Invalid fixture policy");
  std::string text(length + 1, '\0');
  if (napi_get_value_string_utf8(env, args[0], text.data(), text.size(), &length) != napi_ok) return error(env, "Invalid fixture policy");
  text.resize(length);
  if (text.find('\0') != std::string::npos) return error(env, "Invalid fixture policy");
  NSString *json = [NSString stringWithUTF8String:text.c_str()];
  if (!json) return error(env, "Invalid fixture policy");
  [fixture compileCandidate:json];
  return done(env);
}
static napi_value setFrame(napi_env env, napi_callback_info info) {
  if (!thread(env)) return nullptr;
  size_t argc = 4; napi_value args[4]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double values[4];
  if (argc != 4 || !fixture.webView) return error(env, "Invalid frame");
  for (int i = 0; i < 4; i++) if (napi_get_value_double(env, args[i], &values[i]) != napi_ok || !std::isfinite(values[i]) || std::abs(values[i]) > 100000) return error(env, "Invalid frame");
  if (values[2] <= 0 || values[3] <= 0) return error(env, "Invalid frame");
  napi_value visible; napi_get_boolean(env, [fixture frameX:values[0] y:values[1] width:values[2] height:values[3]], &visible); return visible;
}
static napi_value start(napi_env env, napi_callback_info info) {
  if (!thread(env)) return nullptr;
  size_t argc = 3; napi_value args[3]; napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  double port, embedPort;
  if ((argc != 2 && argc != 3) || napi_get_value_double(env, args[0], &port) != napi_ok || napi_get_value_double(env, args[1], &embedPort) != napi_ok ||
      !std::isfinite(port) || std::floor(port) != port || port < 1 || port > 65535 ||
      !std::isfinite(embedPort) || std::floor(embedPort) != embedPort || embedPort < 1 || embedPort > 65535 || port == embedPort ||
      ![fixture.status isEqualToString:@"attached"]) return error(env, "Invalid fixture port or state");
  NSString *path = @"/watch";
  if (argc == 3) {
    size_t length = 0;
    if (napi_get_value_string_utf8(env, args[2], nullptr, 0, &length) != napi_ok || length != 47) return error(env, "Invalid fixture path");
    std::string value(length + 1, '\0');
    if (napi_get_value_string_utf8(env, args[2], value.data(), value.size(), &length) != napi_ok) return error(env, "Invalid fixture path");
    value.resize(length);
    if (value.find('\0') != std::string::npos) return error(env, "Invalid fixture path");
    path = [NSString stringWithUTF8String:value.c_str()];
    if (!path || [path rangeOfString:@"^/v1/[a-f0-9]{32}/index\\.html$" options:NSRegularExpressionSearch].location == NSNotFound) return error(env, "Invalid fixture path");
  }
  [fixture start:(NSInteger)port embedPort:(NSInteger)embedPort path:path]; return done(env);
}
static napi_value snapshot(napi_env env, napi_callback_info info) {
  if (!thread(env)) return nullptr;
  napi_value value; napi_create_string_utf8(env, fixture.status.UTF8String, NAPI_AUTO_LENGTH, &value); return value;
}
static napi_value destroy(napi_env env, napi_callback_info info) { if (!thread(env)) return nullptr; [fixture destroy]; return done(env); }
static napi_value init(napi_env env, napi_value exports) {
  fixture = [MTEmbedFixture new];
  napi_property_descriptor props[] = {
    { "attach", nullptr, attach, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "compileCandidate", nullptr, compileCandidate, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "setFrame", nullptr, setFrame, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "start", nullptr, start, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "snapshot", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "destroy", nullptr, destroy, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
