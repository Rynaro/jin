#import <WebKit/WebKit.h>
#import <objc/runtime.h>

/// Implemented in Rust so the URL rule has ordinary unit coverage.
extern bool jin_allows_google_maps_embed_frame_url(const char *raw_url);

@interface JinMapsNavigationDelegateProxy : NSObject <WKNavigationDelegate>

@property(nonatomic, strong) id originalDelegate;

@end

@implementation JinMapsNavigationDelegateProxy

- (BOOL)respondsToSelector:(SEL)selector {
  return [super respondsToSelector:selector] || [self.originalDelegate respondsToSelector:selector];
}

- (id)forwardingTargetForSelector:(SEL)selector {
  if ([self.originalDelegate respondsToSelector:selector]) {
    return self.originalDelegate;
  }
  return [super forwardingTargetForSelector:selector];
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)action
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  WKFrameInfo *targetFrame = action.targetFrame;
  NSString *absoluteURL = action.request.URL.absoluteString;
  const char *rawURL = absoluteURL.UTF8String;
  if (targetFrame != nil && !targetFrame.isMainFrame && rawURL != NULL &&
      jin_allows_google_maps_embed_frame_url(rawURL)) {
    decisionHandler(WKNavigationActionPolicyAllow);
    return;
  }

  SEL selector = _cmd;
  if ([self.originalDelegate respondsToSelector:selector]) {
    typedef void (*NavigationPolicyCallback)(id, SEL, WKWebView *, WKNavigationAction *,
                                             void (^)(WKNavigationActionPolicy));
    NavigationPolicyCallback callback =
        (NavigationPolicyCallback)[self.originalDelegate methodForSelector:selector];
    callback(self.originalDelegate, selector, webView, action, decisionHandler);
    return;
  }

  decisionHandler(WKNavigationActionPolicyCancel);
}

@end

void jin_install_google_maps_frame_navigation_proxy(void *rawWebView) {
  WKWebView *webView = (__bridge WKWebView *)rawWebView;
  id originalDelegate = webView.navigationDelegate;
  if (originalDelegate == nil || [originalDelegate isKindOfClass:JinMapsNavigationDelegateProxy.class]) {
    return;
  }

  JinMapsNavigationDelegateProxy *proxy = [JinMapsNavigationDelegateProxy new];
  proxy.originalDelegate = originalDelegate;
  webView.navigationDelegate = proxy;

  static char proxyAssociationKey;
  objc_setAssociatedObject(webView, &proxyAssociationKey, proxy, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
