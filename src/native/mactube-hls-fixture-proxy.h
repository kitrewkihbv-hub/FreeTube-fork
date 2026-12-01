// Offline-only AVAssetResourceLoader prototype, inspired by SmartTubeIOS's
// YTHLSProxyLoader (GPL-3.0, rev 6bd85d39ab9458b3dc2582597dc7ed10c2fd8dce).
// This is NOT a production proxy: loopback only, no credentials, full bounded
// resource fetches, no token injection, quality/language handling or live HLS.
#if !defined(MACTUBE_HLS_PROXY_TEST) || !defined(MACTUBE_NATIVE_TEST)
#error HLS fixture proxy must only be used in synthetic native test builds
#endif
#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>

static NSString *const MTFixtureScheme = @"mactube-fixture-hls";
static const NSUInteger MTFixtureResponseLimit = 16 * 1024 * 1024;
static const NSUInteger MTFixturePlaylistLimit = 1024 * 1024;

@interface MTHLSFixtureRequest : NSObject
@property(nonatomic, strong) AVAssetResourceLoadingRequest *loading;
@property(nonatomic, strong) NSMutableData *data;
@property(nonatomic, strong) NSURL *url;
@property(nonatomic, strong) NSURLSessionDataTask *task;
@property(nonatomic, copy) NSString *mime;
@property(nonatomic) BOOL rejected;
@end
@implementation MTHLSFixtureRequest
@end

@interface MTHLSFixtureProxy : NSObject <AVAssetResourceLoaderDelegate, NSURLSessionDataDelegate, NSURLSessionTaskDelegate>
@property(nonatomic) NSInteger port;
@property(nonatomic, copy) NSString *unsolved;
@property(nonatomic, copy) NSString *solved;
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSMutableDictionary<NSNumber *, MTHLSFixtureRequest *> *requests;
@property(nonatomic) BOOL stopped;
@property(nonatomic) NSInteger acceptedCount;
@property(nonatomic) NSInteger rejectedCount;
@property(nonatomic) NSInteger responseCount;
@property(nonatomic) NSInteger playlistCount;
@property(nonatomic) NSInteger mediaCount;
@property(nonatomic) NSInteger rewriteFailureCount;
@property(nonatomic, strong) NSMutableArray<NSDictionary *> *trace;
- (instancetype)initWithPort:(NSInteger)port unsolved:(NSString *)unsolved solved:(NSString *)solved;
- (NSURL *)proxyURL:(NSURL *)url;
- (void)stop;
@end

@implementation MTHLSFixtureProxy
- (instancetype)initWithPort:(NSInteger)port unsolved:(NSString *)unsolved solved:(NSString *)solved {
  if ((self = [super init])) {
    _port = port; _unsolved = [unsolved copy]; _solved = [solved copy];
    _requests = [NSMutableDictionary dictionary]; _trace = [NSMutableArray array];
    NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    config.HTTPCookieStorage = nil;
    config.HTTPShouldSetCookies = NO;
    config.URLCredentialStorage = nil;
    config.URLCache = nil;
    config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    config.timeoutIntervalForRequest = 10;
    config.timeoutIntervalForResource = 15;
    _session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:[NSOperationQueue mainQueue]];
  }
  return self;
}
- (BOOL)trusted:(NSURL *)url {
  if (!url || url.absoluteString.length > 16000) return NO;
  NSURLComponents *c = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
  return c && [c.scheme.lowercaseString isEqualToString:@"http"] && [c.host isEqualToString:@"127.0.0.1"] &&
    c.port && c.port.integerValue == self.port && !c.user && !c.password && !c.fragment && c.URL;
}
- (NSURL *)mappedURL:(NSURL *)url {
  if (![self trusted:url]) return nil;
  NSURLComponents *c = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
  if (self.unsolved.length && self.solved.length) {
    NSString *from = [NSString stringWithFormat:@"/n/%@/", self.unsolved];
    NSString *to = [NSString stringWithFormat:@"/n/%@/", self.solved];
    c.percentEncodedPath = [c.percentEncodedPath stringByReplacingOccurrencesOfString:from withString:to];
  }
  return c.URL;
}
- (NSURL *)proxyURL:(NSURL *)url {
  NSURL *mapped = [self mappedURL:url];
  if (!mapped) return nil;
  NSURLComponents *c = [NSURLComponents componentsWithURL:mapped resolvingAgainstBaseURL:NO];
  c.scheme = MTFixtureScheme;
  return c.URL;
}
- (NSURL *)realURL:(NSURL *)url {
  NSURLComponents *c = url ? [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO] : nil;
  if (!c || ![c.scheme isEqualToString:MTFixtureScheme]) return nil;
  c.scheme = @"http";
  return [self trusted:c.URL] ? c.URL : nil;
}
- (NSString *)rewriteURI:(NSString *)value base:(NSURL *)base playlist:(BOOL)playlist {
  if (!value.length || value.length > 16000 || [value rangeOfCharacterFromSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].location != NSNotFound) return nil;
  NSURL *resolved = [[NSURL URLWithString:value relativeToURL:base] absoluteURL];
  // Like upstream, only playlist URLs use the custom scheme. AVPlayer fetches
  // binary resources directly; validating them here does not constrain redirects.
  return (playlist ? [self proxyURL:resolved] : [self mappedURL:resolved]).absoluteString;
}
- (NSData *)rewritePlaylist:(NSData *)data base:(NSURL *)base {
  if (data.length > MTFixturePlaylistLimit) return nil;
  NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  if (!text || ![text hasPrefix:@"#EXTM3U"]) return nil;
  NSRegularExpression *uri = [NSRegularExpression regularExpressionWithPattern:@"(?:^|[:,])URI=\\\"([^\\\"]+)\\\"" options:0 error:nil];
  BOOL master = [text containsString:@"#EXT-X-STREAM-INF:"] || [text containsString:@"#EXT-X-MEDIA:"];
  NSMutableArray<NSString *> *result = [NSMutableArray array];
  for (NSString *raw in [text componentsSeparatedByString:@"\n"]) {
    NSString *line = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (!line.length) { [result addObject:raw]; continue; }
    if (![line hasPrefix:@"#"]) {
      NSString *replacement = [self rewriteURI:line base:base playlist:master];
      if (!replacement) return nil;
      [result addObject:replacement];
      continue;
    }
    // Variable substitution could introduce a URL after validation.
    if ([line hasPrefix:@"#EXT-X-DEFINE:"]) return nil;
    if ([line.uppercaseString containsString:@"URI="]) {
      NSArray<NSTextCheckingResult *> *matches = [uri matchesInString:line options:0 range:NSMakeRange(0, line.length)];
      if (matches.count != 1) return nil;
      NSRange valueRange = [matches.firstObject rangeAtIndex:1];
      BOOL childPlaylist = master && ([line hasPrefix:@"#EXT-X-MEDIA:"] || [line hasPrefix:@"#EXT-X-I-FRAME-STREAM-INF:"]);
      NSString *replacement = [self rewriteURI:[line substringWithRange:valueRange] base:base playlist:childPlaylist];
      if (!replacement) return nil;
      [result addObject:[line stringByReplacingCharactersInRange:valueRange withString:replacement]];
    } else {
      [result addObject:raw];
    }
  }
  return [[result componentsJoinedByString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
}
- (void)stop {
  if (self.stopped) return;
  self.stopped = YES;
  [self.session invalidateAndCancel];
  for (MTHLSFixtureRequest *record in self.requests.allValues) {
    [record.loading finishLoadingWithError:[NSError errorWithDomain:@"MacTubeFixtureProxy" code:1 userInfo:nil]];
  }
  [self.requests removeAllObjects];
  self.session = nil;
}
- (BOOL)resourceLoader:(AVAssetResourceLoader *)resourceLoader shouldWaitForLoadingOfRequestedResource:(AVAssetResourceLoadingRequest *)loading {
  if (self.stopped || ![NSThread isMainThread]) return NO;
  NSURL *url = [self realURL:loading.request.URL];
  if (!url) { self.rejectedCount++; return NO; }
  self.acceptedCount++;
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
  request.HTTPMethod = @"GET";
  request.HTTPShouldHandleCookies = NO;
  NSURLSessionDataTask *task = [self.session dataTaskWithRequest:request];
  MTHLSFixtureRequest *record = [[MTHLSFixtureRequest alloc] init];
  record.loading = loading; record.url = url; record.task = task; record.data = [NSMutableData data];
  self.requests[@(task.taskIdentifier)] = record;
  [task resume];
  return YES;
}
- (void)resourceLoader:(AVAssetResourceLoader *)resourceLoader didCancelLoadingRequest:(AVAssetResourceLoadingRequest *)loading {
  for (NSNumber *key in self.requests.allKeys) {
    MTHLSFixtureRequest *record = self.requests[key];
    if (record.loading == loading) {
      [self.requests removeObjectForKey:key];
      [record.task cancel];
      break;
    }
  }
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completionHandler {
  // No redirects in the fixture. Never forward anything to another origin.
  self.requests[@(task.taskIdentifier)].rejected = YES;
  completionHandler(nil);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
  MTHLSFixtureRequest *record = self.requests[@(task.taskIdentifier)];
  NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
  if (!record || !http || http.statusCode != 200 || ![self trusted:response.URL] ||
      ![response.URL.absoluteString isEqualToString:record.url.absoluteString] ||
      response.expectedContentLength > (long long)MTFixtureResponseLimit) {
    record.rejected = YES;
    completionHandler(NSURLSessionResponseCancel);
    return;
  }
  self.responseCount++;
  record.mime = http.MIMEType.lowercaseString;
  completionHandler(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
  MTHLSFixtureRequest *record = self.requests[@(task.taskIdentifier)];
  if (!record) { [task cancel]; return; }
  if (data.length > MTFixtureResponseLimit - record.data.length) { record.rejected = YES; [task cancel]; return; }
  [record.data appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
  NSNumber *key = @(task.taskIdentifier);
  MTHLSFixtureRequest *record = self.requests[key];
  if (!record) return;
  [self.requests removeObjectForKey:key];
  if (error || record.rejected || self.stopped) {
    [record.loading finishLoadingWithError:[NSError errorWithDomain:@"MacTubeFixtureProxy" code:2 userInfo:nil]];
    return;
  }
  BOOL playlist = [record.mime containsString:@"mpegurl"] || [record.url.pathExtension.lowercaseString isEqualToString:@"m3u8"];
  if (playlist) self.playlistCount++; else self.mediaCount++;
  NSData *data = playlist ? [self rewritePlaylist:record.data base:record.url] : record.data;
  if (!data) { self.rewriteFailureCount++; [record.loading finishLoadingWithError:[NSError errorWithDomain:@"MacTubeFixtureProxy" code:3 userInfo:nil]]; return; }
  AVAssetResourceLoadingContentInformationRequest *info = record.loading.contentInformationRequest;
  if (info) {
    info.contentType = playlist ? @"public.m3u-playlist" : ([record.mime containsString:@"mp4"] ? @"public.mpeg-4" : @"public.mpeg-2-transport-stream");
    info.contentLength = (long long)data.length;
    info.byteRangeAccessSupported = NO;
  }
  AVAssetResourceLoadingDataRequest *request = record.loading.dataRequest;
  if (request) {
    long long offset = MAX(request.requestedOffset, request.currentOffset);
    if (offset < 0 || (unsigned long long)offset > data.length || request.requestedLength < 0) {
      [record.loading finishLoadingWithError:[NSError errorWithDomain:@"MacTubeFixtureProxy" code:4 userInfo:nil]];
      return;
    }
    NSUInteger available = data.length - (NSUInteger)offset;
    NSUInteger count = request.requestsAllDataToEndOfResource ? available : MIN(available, (NSUInteger)request.requestedLength);
    if (self.trace.count < 20) [self.trace addObject:@{ @"playlist": @(playlist), @"size": @(data.length),
      @"requestedOffset": @(request.requestedOffset), @"currentOffset": @(request.currentOffset),
      @"requestedLength": @(request.requestedLength), @"all": @(request.requestsAllDataToEndOfResource), @"count": @(count) }];
    [request respondWithData:[data subdataWithRange:NSMakeRange((NSUInteger)offset, count)]];
  }
  [record.loading finishLoading];
}
@end
