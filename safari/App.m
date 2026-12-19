#import <AppKit/AppKit.h>
#import <SafariServices/SafariServices.h>

@interface StayFocusedAppDelegate : NSObject <NSApplicationDelegate>
@property (strong) NSWindow *window;
@property (strong) NSTextField *status;
@end

@implementation StayFocusedAppDelegate
- (NSTextField *)label:(NSString *)text size:(CGFloat)size bold:(BOOL)bold {
    NSTextField *label = [NSTextField wrappingLabelWithString:text];
    label.font = [NSFont systemFontOfSize:size weight:bold ? NSFontWeightSemibold : NSFontWeightRegular];
    return label;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSMenu *menu = [NSMenu new];
    NSMenuItem *appMenu = [NSMenuItem new];
    appMenu.submenu = [NSMenu new];
    [appMenu.submenu addItemWithTitle:@"Quit Stay Focused" action:@selector(terminate:) keyEquivalent:@"q"];
    [menu addItem:appMenu];
    NSApp.mainMenu = menu;

    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 580, 520)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"Stay Focused for Safari";
    self.window.releasedWhenClosed = NO;

    NSStackView *stack = [NSStackView new];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeLeading;
    stack.spacing = 18;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.window.contentView addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.leadingAnchor constraintEqualToAnchor:self.window.contentView.leadingAnchor constant:36],
        [stack.trailingAnchor constraintEqualToAnchor:self.window.contentView.trailingAnchor constant:-36],
        [stack.topAnchor constraintEqualToAnchor:self.window.contentView.topAnchor constant:32],
    ]];

    [stack addArrangedSubview:[self label:@"Get back to work." size:28 bold:YES]];
    [stack addArrangedSubview:[self label:@"Block LinkedIn, YouTube, news, shopping, and review sites. Every visit shows your work reminder." size:14 bold:NO]];
    self.status = [self label:@"Checking Safari extension…" size:14 bold:YES];
    [stack addArrangedSubview:self.status];
    [stack addArrangedSubview:[self label:@"1. Open Safari Extensions settings.\n2. Enable Stay Focused and allow access to the sites you want blocked.\n3. Use the toolbar button to set your task and edit the lists." size:14 bold:NO]];

    NSButton *settings = [NSButton buttonWithTitle:@"Open Safari Extensions" target:self action:@selector(openSettings:)];
    settings.bezelStyle = NSBezelStyleRounded;
    settings.keyEquivalent = @"\r";
    [stack addArrangedSubview:settings];

    BOOL localBuild = [[[NSBundle mainBundle] objectForInfoDictionaryKey:@"StayFocusedLocalBuild"] boolValue];
    if (localBuild) {
        NSTextField *note = [self label:@"Local development build: Safari requires Settings → Advanced → Show features for web developers, then Developer → Allow unsigned extensions. Safari resets this permission when it quits." size:12 bold:NO];
        note.textColor = NSColor.secondaryLabelColor;
        [stack addArrangedSubview:note];
    }
    NSString *version = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    NSTextField *footer = [self label:[NSString stringWithFormat:@"Version %@ · Settings stay in Safari. You can close this app after setup.", version] size:12 bold:NO];
    footer.textColor = NSColor.secondaryLabelColor;
    [stack addArrangedSubview:footer];
    for (NSView *view in stack.arrangedSubviews) {
        if ([view isKindOfClass:NSTextField.class]) [view.widthAnchor constraintEqualToAnchor:stack.widthAnchor].active = YES;
    }
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    [self refreshStatus];
}

- (void)refreshStatus {
    NSString *identifier = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"StayFocusedExtensionIdentifier"];
    [SFSafariExtensionManager getStateOfSafariExtensionWithIdentifier:identifier completionHandler:^(SFSafariExtensionState *state, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            self.status.stringValue = error ? @"Open Safari settings to finish setup." :
                state.enabled ? @"Enabled in Safari. Check site access in Extensions settings." : @"Ready to enable in Safari.";
        });
    }];
}

- (void)applicationDidBecomeActive:(NSNotification *)notification { if (self.status) [self refreshStatus]; }

- (void)openSettings:(id)sender {
    NSString *identifier = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"StayFocusedExtensionIdentifier"];
    [SFSafariApplication showPreferencesForExtensionWithIdentifier:identifier completionHandler:^(NSError *error) {
        if (error) dispatch_async(dispatch_get_main_queue(), ^{
            self.status.stringValue = @"In Safari, open Settings → Extensions. For this local build, first allow unsigned extensions in the Developer tab.";
        });
    }];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        StayFocusedAppDelegate *delegate = [StayFocusedAppDelegate new];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
    }
    return 0;
}
