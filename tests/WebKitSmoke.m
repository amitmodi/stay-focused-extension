#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static void check(BOOL condition, NSString *message) {
    if (!condition) { fprintf(stderr, "FAIL: %s\n", message.UTF8String); exit(1); }
}

static void waitFor(BOOL (^condition)(void), NSString *description) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:20];
    while (!condition() && deadline.timeIntervalSinceNow > 0)
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    check(condition(), [@"Timed out: " stringByAppendingString:description]);
}

static id javascript(WKWebView *view, NSString *script) {
    __block BOOL done = NO;
    __block id result;
    __block NSError *failure;
    [view callAsyncJavaScript:script arguments:nil inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *error) {
        result = value; failure = error; done = YES;
    }];
    waitFor(^BOOL { return done; }, @"JavaScript response");
    check(!failure, failure.description ?: @"JavaScript error");
    return result;
}

@interface NavigationProbe : NSObject <WKNavigationDelegate>
@property BOOL finished;
@property BOOL committed;
@property (strong) NSURL *redirect;
@property (strong) NSError *failure;
@property (copy) NSString *extensionScheme;
@end

@implementation NavigationProbe
- (void)webView:(WKWebView *)view didCommitNavigation:(WKNavigation *)navigation { self.committed = YES; }
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation { self.finished = YES; }
- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) self.failure = error;
}
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    if (self.extensionScheme && [action.request.URL.scheme isEqualToString:self.extensionScheme]) {
        self.redirect = action.request.URL;
        decisionHandler(WKNavigationActionPolicyCancel);
    } else decisionHandler(WKNavigationActionPolicyAllow);
}
@end

@interface FocusTestTab : NSObject <WKWebExtensionTab>
@property (strong) WKWebView *view;
@end
@implementation FocusTestTab
- (WKWebView *)webViewForWebExtensionContext:(WKWebExtensionContext *)context { return self.view; }
- (NSURL *)urlForWebExtensionContext:(WKWebExtensionContext *)context { return self.view.URL; }
@end

static void loadPage(WKWebView *view, NSURL *url, NavigationProbe *probe) {
    probe.finished = NO; probe.committed = NO; probe.redirect = nil; probe.failure = nil;
    [view loadRequest:[NSURLRequest requestWithURL:url]];
    waitFor(^BOOL { return probe.finished || probe.redirect || probe.failure; }, url.absoluteString);
    check(!probe.failure, probe.failure.description ?: @"Navigation error");
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        check(argc == 2, @"Pass the Safari app-extension bundle path.");
        [NSApplication sharedApplication];
        __block WKWebExtension *extension;
        __block NSError *parseError;
        __block BOOL parsed = NO;
        NSBundle *bundle = [NSBundle bundleWithPath:[NSString stringWithUTF8String:argv[1]]];
        [WKWebExtension extensionWithAppExtensionBundle:bundle completionHandler:^(WKWebExtension *value, NSError *error) {
            extension = value; parseError = error; parsed = YES;
        }];
        waitFor(^BOOL { return parsed; }, @"WebKit manifest parsing");
        check(extension && !parseError && extension.errors.count == 0, [NSString stringWithFormat:@"Manifest: %@ %@", parseError, extension.errors]);

        // An isolated in-memory WebKit host, never the user's Safari data store.
        WKWebsiteDataStore *dataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKWebExtensionControllerConfiguration *configuration = WKWebExtensionControllerConfiguration.nonPersistentConfiguration;
        configuration.defaultWebsiteDataStore = dataStore;
        WKWebViewConfiguration *base = [WKWebViewConfiguration new];
        base.websiteDataStore = dataStore;
        configuration.webViewConfiguration = base;
        WKWebExtensionController *controller = [[WKWebExtensionController alloc] initWithConfiguration:configuration];
        WKWebExtensionContext *context = [WKWebExtensionContext contextForExtension:extension];
        context.hasAccessToPrivateData = YES; // The test's in-memory views are private.
        [WKWebExtensionMatchPattern registerCustomURLScheme:@"safari-web-extension"];
        context.baseURL = [NSURL URLWithString:@"safari-web-extension://stay-focused-test/"];
        for (WKWebExtensionPermission permission in extension.requestedPermissions)
            [context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forPermission:permission];
        for (WKWebExtensionMatchPattern *pattern in extension.requestedPermissionMatchPatterns)
            [context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forMatchPattern:pattern];

        // Attach the browsing view before the worker installs its network rules.
        // This host must register the same tab for redirects and content scripts.
        WKWebViewConfiguration *webConfig = [WKWebViewConfiguration new];
        webConfig.websiteDataStore = dataStore;
        webConfig.webExtensionController = controller;
        WKWebView *web = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1100, 900) configuration:webConfig];
        NSWindow *testWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1100, 900) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        testWindow.contentView = web;
        NavigationProbe *webProbe = [NavigationProbe new];
        webProbe.extensionScheme = context.baseURL.scheme;
        web.navigationDelegate = webProbe;
        NSError *error;
        check([controller loadExtensionContext:context error:&error], error.description ?: @"Load extension context");
        FocusTestTab *videoTab = [FocusTestTab new];
        videoTab.view = web;
        [controller didOpenTab:videoTab];
        __block BOOL backgroundLoaded = NO;
        [context loadBackgroundContentWithCompletionHandler:^(NSError *failure) { check(!failure, failure.description); backgroundLoaded = YES; }];
        waitFor(^BOOL { return backgroundLoaded; }, @"Module service worker");

        WKWebView *page = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1100, 900) configuration:context.webViewConfiguration];
        NavigationProbe *pageProbe = [NavigationProbe new];
        page.navigationDelegate = pageProbe;
        loadPage(page, context.optionsPageURL, pageProbe);
        NSDictionary *state = javascript(page, @"const {send}=await import('./lib/platform.js'); return await send('GET_STATE');");
        check([state[@"activeDomains"] count] == 190 && [state[@"missingDomains"] count] == 0, [NSString stringWithFormat:@"All 190 domains active: %@", state]);
        check([javascript(page, @"return (await browser.declarativeNetRequest.getDynamicRules()).length;") integerValue] == 195, @"WebKit accepted 195 dynamic rules including work and video exceptions");
        puts("PASS: WebKit parses the app bundle and runs the real module worker, permissions, messaging, storage, and 195 dynamic rules.");

        javascript(page, @"const {send}=await import('./lib/platform.js'); const state=await send('GET_STATE'); state.settings.focus='Finish the Safari port'; await send('SAVE_SETTINGS',{settings:state.settings}); return true;");
        loadPage(page, context.optionsPageURL, pageProbe);
        check([javascript(page, @"const {send}=await import('./lib/platform.js'); return (await send('GET_STATE')).settings.focus;") isEqual:@"Finish the Safari port"], @"Saved task survives page reload");

        // Use a regular browsing view to exercise WebKit's actual redirect engine.
        // Capture the extension URL, then load it using the extension configuration
        // as a browser must do when crossing from a web origin to an extension.
        for (NSString *url in @[@"https://timesofindia.indiatimes.com/us", @"https://www.cnn.com/", @"https://techcrunch.com/",
                                @"https://www.amazon.com/", @"https://www.theinformation.com/", @"https://www.yelp.com/",
                                @"https://www.linkedin.com/feed/", @"https://www.youtube.com/", @"https://www.youtube.com/shorts/"]) {
            loadPage(web, [NSURL URLWithString:url], webProbe);
            check([webProbe.redirect.path isEqualToString:@"/blocked.html"], [NSString stringWithFormat:@"Expected work reminder for %@; redirect=%@, actual=%@, context errors=%@", url, webProbe.redirect, web.URL, context.errors]);
            loadPage(page, webProbe.redirect, pageProbe);
            check([javascript(page, @"return document.title === 'Get back to work · Stay Focused' && document.querySelector('#reminder').textContent === 'Close this site and return to your task.';") boolValue], @"Direct work reminder rendered");
            check([javascript(page, @"const {send}=await import('./lib/platform.js'); return (await send('GET_STATE')).settings.focus;") isEqual:@"Finish the Safari port"], @"Personal task available on reminder page");
            printf("PASS: WebKit redirect and reminder: %s\n", url.UTF8String);
        }

        // A declaration in the rule JSON alone doesn't prove that WebKit
        // applies the AWS exclusion on a real top-level navigation.
        webProbe.finished = NO; webProbe.committed = NO; webProbe.redirect = nil; webProbe.failure = nil;
        [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"https://aws.amazon.com/"]]];
        waitFor(^BOOL { return webProbe.committed || webProbe.redirect || webProbe.failure; }, @"AWS navigation");
        check(!webProbe.redirect, @"AWS must bypass the Amazon shopping redirect");
        check(webProbe.committed && [web.URL.host isEqualToString:@"aws.amazon.com"], @"AWS work page commits in WebKit");
        [web stopLoading];
        puts("PASS: AWS opens while Amazon shopping remains blocked.");

        // loadHTMLString(baseURL:) injects JS but does not load this manifest's
        // CSS in WebKit. Use a real origin navigation to exercise both, then
        // replace the page body with a deterministic player layout fixture.
        webProbe.finished = NO; webProbe.committed = NO; webProbe.redirect = nil; webProbe.failure = nil;
        [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"https://www.youtube.com/watch?v=U9mJuUkhUzk"]]];
        waitFor(^BOOL { return webProbe.committed || webProbe.redirect || webProbe.failure; }, @"YouTube navigation commit");
        check(!webProbe.failure, webProbe.failure.description ?: @"YouTube origin loaded");
        check(!webProbe.redirect, @"Approved video bypasses the network reminder rule");
        waitFor(^BOOL { return [javascript(web, @"return document.documentElement.getAttribute('data-stay-focused-youtube') === 'allowed';") boolValue]; }, @"Approved video through the WebKit content script and worker");
        waitFor(^BOOL { return [javascript(web, @"return !!document.querySelector('#movie_player');") boolValue]; }, @"Real YouTube player element");
        check([javascript(web, @"return getComputedStyle(document.querySelector('#movie_player')).position==='fixed';") boolValue], @"Real YouTube page receives video-only styles");
        javascript(web, @"const make=(tag,id,text)=>{const el=document.createElement(tag);if(id)el.id=id;if(text)el.textContent=text;return el;};const main=make('main');main.style.transform='translateZ(0)';const player=make('div','movie_player');const play=make('button',null,'Play');play.className='ytp-play-button';const next=make('button',null,'Next');next.className='ytp-next-button';player.append(make('video'),play,next);main.append(player,make('aside','recommendations','Recommendations'),make('section','comments','Comments'));document.body.replaceChildren(make('nav','feed','Feed'),main);return true;");
        NSDictionary *styles = javascript(web, @"return Object.fromEntries(['#feed','#comments','#recommendations','.ytp-next-button','.ytp-play-button'].map(s=>[s,{visibility:getComputedStyle(document.querySelector(s)).visibility,display:getComputedStyle(document.querySelector(s)).display}]));");
        check([javascript(web, @"return ['#feed','#comments','#recommendations'].every(s=>getComputedStyle(document.querySelector(s)).visibility==='hidden') && getComputedStyle(document.querySelector('.ytp-next-button')).display==='none' && getComputedStyle(document.querySelector('.ytp-play-button')).visibility==='visible';") boolValue], [NSString stringWithFormat:@"Only player controls remain visible: %@", styles]);
        check([javascript(web, @"const box=document.querySelector('#movie_player').getBoundingClientRect(); return box.x===0 && box.y===0 && box.width===innerWidth && box.height===innerHeight;") boolValue], @"Player fills the WebKit viewport");
        javascript(web, @"document.querySelector('video').dispatchEvent(new Event('ended')); return true;");
        check([javascript(web, @"return document.documentElement.getAttribute('data-stay-focused-youtube')==='pending' && !!document.querySelector('#stay-focused-youtube-gate');") boolValue], @"Finished video returns to the work gate");
        puts("PASS: WebKit content-script messaging approves an exact video, hides distractions, fills the viewport, and stops after the video ends.");
        check(context.errors.count == 0, [NSString stringWithFormat:@"Runtime errors: %@", context.errors]);
        [controller unloadExtensionContext:context error:nil];
        puts("PASS: Isolated WebKit smoke test. This does not assert activation in the user's Safari.");
    }
    return 0;
}
