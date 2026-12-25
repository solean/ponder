#import <Cocoa/Cocoa.h>
#import <objc/runtime.h>

#import "_cgo_export.h"
#import "menu_bar_darwin.h"

// The dropdown opens with two Control Center style rows, each a title over its
// current status plus a switch: "Live Tracking" starts or stops the tracker,
// "Game Overlay" shows or hides the overlay. Every
// entry point runs on the main thread (Go calls through application.InvokeSync;
// AppKit delivers actions there), so this state needs no locking.

static const CGFloat ponderSwitchWidth = 360; // Fits "In match vs <name> · Game 2 · Turn 5 · <deck>".
static const CGFloat ponderSwitchInset = 14;
static const CGFloat ponderSwitchPadding = 6;
static const CGFloat ponderSwitchGap = 12;

// AppKit fills an NSSwitch with the accent color only while its window has
// key appearance, and a menu's window never does, so the switch would read
// gray even when on. Control Center's own menus draw their switches in windows
// that do have it. To match them, each row marks the menu window it lands in,
// and that window's class answers the private -hasKeyAppearance with YES for
// marked windows only; every other window keeps AppKit's answer. If a future
// macOS drops the method, nothing is installed and the switch falls back to
// gray.
static char ponderForcedKeyAppearance;
static NSMutableDictionary<NSString *, NSValue *> *ponderOriginalKeyAppearance;

static BOOL ponderHasKeyAppearance(NSWindow *self, SEL _cmd) {
    if (objc_getAssociatedObject(self, &ponderForcedKeyAppearance) != nil) {
        return YES;
    }
    // Look up by the class that installed this override, not the instance's
    // class, so a subclass inheriting it still reaches the right original.
    for (Class cls = object_getClass(self); cls != Nil; cls = class_getSuperclass(cls)) {
        NSValue *original = ponderOriginalKeyAppearance[NSStringFromClass(cls)];
        if (original != nil) {
            return ((BOOL (*)(id, SEL))original.pointerValue)(self, _cmd);
        }
    }
    return NO;
}

static void ponderForceKeyAppearance(NSWindow *window, BOOL force) {
    if (window == nil) {
        return;
    }
    Class cls = [window class]; // -class sees through KVO's dynamic subclass.
    SEL sel = NSSelectorFromString(@"hasKeyAppearance");
    if (force) {
        if (ponderOriginalKeyAppearance == nil) {
            ponderOriginalKeyAppearance = [NSMutableDictionary dictionary];
        }
        NSString *key = NSStringFromClass(cls);
        if (ponderOriginalKeyAppearance[key] == nil) {
            Method method = class_getInstanceMethod(cls, sel);
            if (method == NULL) {
                return;
            }
            ponderOriginalKeyAppearance[key] = [NSValue valueWithPointer:method_getImplementation(method)];
            // Add the override on the menu window's own class when it only
            // inherits the method, so NSWindow itself is never changed.
            if (!class_addMethod(cls, sel, (IMP)ponderHasKeyAppearance, method_getTypeEncoding(method))) {
                method_setImplementation(method, (IMP)ponderHasKeyAppearance);
            }
        }
    }
    objc_setAssociatedObject(window, &ponderForcedKeyAppearance, force ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

@interface PonderMenuBarSwitchView : NSView
@property(nonatomic, strong) NSTextField *titleLabel;
@property(nonatomic, strong) NSTextField *statusLabel;
@property(nonatomic, strong) NSSwitch *toggle;
@property(nonatomic, copy) void (^onToggle)(bool on);
@end

@implementation PonderMenuBarSwitchView

- (instancetype)initWithTitle:(NSString *)title {
    self = [super initWithFrame:NSMakeRect(0, 0, ponderSwitchWidth, 0)];
    if (self == nil) {
        return nil;
    }
    _titleLabel = [self addLabelWithFont:[NSFont systemFontOfSize:13 weight:NSFontWeightSemibold]
                                   color:[NSColor labelColor]];
    _titleLabel.stringValue = title;
    _statusLabel = [self addLabelWithFont:[NSFont systemFontOfSize:12]
                                    color:[NSColor secondaryLabelColor]];
    _toggle = [[NSSwitch alloc] init];
    _toggle.target = self;
    _toggle.action = @selector(toggled:);
    _toggle.enabled = NO;
    _toggle.accessibilityLabel = title;
    [self addSubview:_toggle];
    [self layoutContent];
    return self;
}

- (BOOL)isFlipped {
    return YES;
}

- (void)viewWillMoveToWindow:(NSWindow *)newWindow {
    ponderForceKeyAppearance(self.window, NO);
    [super viewWillMoveToWindow:newWindow];
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    ponderForceKeyAppearance(self.window, YES);
}

- (NSTextField *)addLabelWithFont:(NSFont *)font color:(NSColor *)color {
    NSTextField *label = [NSTextField labelWithString:@""];
    label.font = font;
    label.textColor = color;
    label.lineBreakMode = NSLineBreakByTruncatingTail;
    label.maximumNumberOfLines = 1;
    [self addSubview:label];
    return label;
}

- (void)toggled:(NSSwitch *)sender {
    self.onToggle(sender.state == NSControlStateValueOn);
}

// Frames rather than Auto Layout: NSMenu sizes a custom item from its view's
// frame. Both lines are always present, so the height only changes with the
// system font size, never with tracking state.
- (void)layoutContent {
    NSSize switchSize = self.toggle.intrinsicContentSize;
    CGFloat textWidth = ponderSwitchWidth - 2 * ponderSwitchInset - switchSize.width - ponderSwitchGap;
    CGFloat y = ponderSwitchPadding;
    for (NSTextField *label in @[ self.titleLabel, self.statusLabel ]) {
        CGFloat height = ceil(label.intrinsicContentSize.height);
        label.frame = NSMakeRect(ponderSwitchInset, y, textWidth, height);
        y += height;
    }
    CGFloat height = y + ponderSwitchPadding;
    [self setFrameSize:NSMakeSize(ponderSwitchWidth, height)];
    self.toggle.frame = NSMakeRect(
        ponderSwitchWidth - ponderSwitchInset - switchSize.width,
        round((height - switchSize.height) / 2),
        switchSize.width,
        switchSize.height
    );
}

@end

@interface PonderMenuBarController : NSObject
@property(nonatomic, strong) NSStatusItem *statusItem;
@property(nonatomic, strong) PonderMenuBarSwitchView *header;
@property(nonatomic, strong) PonderMenuBarSwitchView *overlay;
@property(nonatomic, strong) NSMenuItem *updateItem;          // Hidden until a release is available.
@property(nonatomic, strong) NSMenuItem *updateSeparatorItem; // Hidden with it.
@property(nonatomic, strong) NSImage *onIcon;  // Filled orbs: tracking.
@property(nonatomic, strong) NSImage *offIcon; // Hollow rings: stopped.
@end

@implementation PonderMenuBarController

- (void)openUpdate:(id)sender {
    ponderMenuBarDidOpenUpdate();
}

- (void)open:(id)sender {
    ponderMenuBarDidOpen();
}

- (void)quit:(id)sender {
    ponderMenuBarDidQuit();
}

@end

static PonderMenuBarController *ponderMenuBar = nil;

// Template images let macOS tint the icon for light, dark, and highlighted
// menu bars.
static NSImage *ponderMenuBarImage(const void *png, int length) {
    NSImage *image = [[NSImage alloc] initWithData:[NSData dataWithBytes:png length:length]];
    CGFloat thickness = [[NSStatusBar systemStatusBar] thickness];
    image.size = NSMakeSize(thickness, thickness);
    image.template = YES;
    return image;
}

static NSString *ponderString(const char *value) {
    return value == NULL ? @"" : [NSString stringWithUTF8String:value];
}

void ponderMenuBarCreate(
    const void *onIconPNG,
    int onIconLength,
    const void *offIconPNG,
    int offIconLength,
    const char *title,
    const char *overlayTitle,
    const char *openLabel,
    const char *quitLabel
) {
    if (ponderMenuBar != nil) {
        return;
    }
    PonderMenuBarController *controller = [[PonderMenuBarController alloc] init];
    controller.statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    controller.onIcon = ponderMenuBarImage(onIconPNG, onIconLength);
    controller.offIcon = ponderMenuBarImage(offIconPNG, offIconLength);
    controller.statusItem.button.image = controller.offIcon;
    controller.statusItem.button.imagePosition = NSImageOnly;

    NSMenu *menu = [[NSMenu alloc] init];
    menu.autoenablesItems = NO;
    menu.showsStateColumn = NO;

    controller.header = [[PonderMenuBarSwitchView alloc] initWithTitle:ponderString(title)];
    controller.header.onToggle = ^(bool on) { ponderMenuBarDidToggle(on); };
    controller.overlay = [[PonderMenuBarSwitchView alloc] initWithTitle:ponderString(overlayTitle)];
    controller.overlay.onToggle = ^(bool on) { ponderMenuBarDidToggleOverlay(on); };
    controller.overlay.toggle.enabled = YES;
    for (NSView *view in @[ controller.header, controller.overlay ]) {
        NSMenuItem *item = [[NSMenuItem alloc] init];
        item.view = view;
        [menu addItem:item];
    }
    [menu addItem:[NSMenuItem separatorItem]];

    controller.updateItem = [[NSMenuItem alloc] initWithTitle:@""
                                                     action:@selector(openUpdate:)
                                              keyEquivalent:@""];
    controller.updateItem.target = controller;
    controller.updateItem.hidden = YES;
    [menu addItem:controller.updateItem];
    controller.updateSeparatorItem = [NSMenuItem separatorItem];
    controller.updateSeparatorItem.hidden = YES;
    [menu addItem:controller.updateSeparatorItem];

    NSMenuItem *openItem = [[NSMenuItem alloc] initWithTitle:ponderString(openLabel)
                                                      action:@selector(open:)
                                               keyEquivalent:@""];
    openItem.target = controller;
    [menu addItem:openItem];
    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:ponderString(quitLabel)
                                                      action:@selector(quit:)
                                               keyEquivalent:@"q"];
    quitItem.target = controller;
    [menu addItem:quitItem];

    controller.statusItem.menu = menu;
    ponderMenuBar = controller;
}

void ponderMenuBarRenderOverlay(bool on, const char *status) {
    if (ponderMenuBar == nil) {
        return;
    }
    PonderMenuBarSwitchView *overlay = ponderMenuBar.overlay;
    overlay.statusLabel.stringValue = ponderString(status);
    overlay.toggle.state = on ? NSControlStateValueOn : NSControlStateValueOff;
    [overlay layoutContent];
}

void ponderMenuBarRender(
    const char *status,
    bool on,
    bool canToggle,
    const char *indicator,
    const char *tooltip,
    const char *update
) {
    if (ponderMenuBar == nil) {
        return;
    }
    PonderMenuBarSwitchView *header = ponderMenuBar.header;
    header.statusLabel.stringValue = ponderString(status);
    header.toggle.state = on ? NSControlStateValueOn : NSControlStateValueOff;
    header.toggle.enabled = canToggle;
    [header layoutContent];

    NSString *tooltipText = ponderString(tooltip);
    header.toolTip = tooltipText;

    NSStatusBarButton *button = ponderMenuBar.statusItem.button;
    NSImage *icon = on ? ponderMenuBar.onIcon : ponderMenuBar.offIcon;
    if (button.image != icon) {
        button.image = icon;
    }
    NSString *indicatorText = ponderString(indicator);
    button.title = indicatorText;
    button.imagePosition = indicatorText.length == 0 ? NSImageOnly : NSImageLeading;
    button.toolTip = tooltipText;

    NSString *updateText = ponderString(update);
    BOOL hideUpdate = updateText.length == 0;
    ponderMenuBar.updateItem.title = updateText;
    ponderMenuBar.updateItem.hidden = hideUpdate;
    ponderMenuBar.updateSeparatorItem.hidden = hideUpdate;
}
