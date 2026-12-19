#import <Foundation/Foundation.h>

// Safari hosts the JavaScript extension. No native messaging or native data access
// is needed, so the app-extension entry point accepts no privileged operations.
@interface StayFocusedWebExtensionHandler : NSObject <NSExtensionRequestHandling>
@end

@implementation StayFocusedWebExtensionHandler
- (void)beginRequestWithExtensionContext:(NSExtensionContext *)context {
    [context completeRequestReturningItems:@[] completionHandler:nil];
}
@end
