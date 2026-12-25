#import "_cgo_export.h"
#import "overlay_button_darwin.h"

// The show/hide button is the one part of the overlay that takes clicks. The
// overlay window lets every click through and is gone while the overlay is
// hidden, so the button lives in its own window, exactly as large as the
// button. That window is a non-activating panel: a click must leave Arena
// frontmost, or the overlay would vanish with the focus change.
//
// Everything here runs on the main thread.

// While the overlay shows, the button sits in the space the overlay page
// leaves at the start of a panel header (.has-corner-button in styles.css).
static const CGFloat ponderHeaderButtonSize = 32;
static const CGFloat ponderHeaderButtonLeft = 9;
static const CGFloat ponderHeaderButtonTop = 11;
// Otherwise it is a tile of its own, flush with the corner.
static const CGFloat ponderTileSize = 44;
// Arena's top navigation on the draft screen; .overlay-panel-draft in
// styles.css starts at the same height.
static const CGFloat ponderDraftTop = 0.0675;
static const CGFloat ponderTooltipGap = 8;
static const NSTimeInterval ponderTooltipDelay = 0.3;

static NSPanel *ponderButtonPanel = nil;
static NSPanel *ponderTooltipPanel = nil;
static bool ponderButtonDraft = false;

static NSColor *ponderColor(int rgb, CGFloat alpha) {
    return [NSColor colorWithSRGBRed:((rgb >> 16) & 0xff) / 255.0
                               green:((rgb >> 8) & 0xff) / 255.0
                                blue:(rgb & 0xff) / 255.0
                               alpha:alpha];
}

static NSPanel *ponderMakePanel(NSView *content) {
    NSPanel *panel = [[NSPanel alloc]
        initWithContentRect:content.frame
                  styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                    backing:NSBackingStoreBuffered
                      defer:YES];
    // As for the overlay window: join Arena's fullscreen Space, and leave with
    // the game in Mission Control.
    panel.collectionBehavior =
        NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary |
        NSWindowCollectionBehaviorCanJoinAllApplications |
        NSWindowCollectionBehaviorTransient |
        NSWindowCollectionBehaviorIgnoresCycle;
    panel.releasedWhenClosed = NO;
    panel.hidesOnDeactivate = NO;
    panel.canHide = NO;
    panel.becomesKeyOnlyIfNeeded = YES;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = NO;
    panel.animationBehavior = NSWindowAnimationBehaviorNone;
    panel.contentView = content;
    return panel;
}

@interface PonderTooltipView : NSView
@property(nonatomic, copy) NSString *text;
@end

@implementation PonderTooltipView

- (NSDictionary<NSAttributedStringKey, id> *)attributes {
    return @{
        NSFontAttributeName : [NSFont systemFontOfSize:12 weight:NSFontWeightMedium],
        NSForegroundColorAttributeName : NSColor.whiteColor,
    };
}

- (NSSize)fittingSize {
    NSSize text = [self.text sizeWithAttributes:self.attributes];
    return NSMakeSize(ceil(text.width) + 20, ceil(text.height) + 12);
}

- (void)drawRect:(NSRect)dirtyRect {
    NSBezierPath *box = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5)
                                                        xRadius:6
                                                        yRadius:6];
    [ponderColor(0x0b0d11, 1) setFill];
    [box fill];
    [ponderColor(0xffffff, 0.18) setStroke];
    [box stroke];
    [self.text drawAtPoint:NSMakePoint(10, 6) withAttributes:self.attributes];
}

@end

@interface PonderOverlayButton : NSButton
@property(nonatomic) BOOL overlayHidden;
@property(nonatomic) BOOL inHeader;
@property(nonatomic) BOOL hovered;
@property(nonatomic, copy) NSString *tooltipText;
@end

@implementation PonderOverlayButton

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self != nil) {
        self.bordered = NO;
        self.title = @"";
        self.target = self;
        self.action = @selector(clicked:);
        [self addTrackingArea:[[NSTrackingArea alloc]
            initWithRect:NSZeroRect
                 options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect
                   owner:self
                userInfo:nil]];
    }
    return self;
}

- (BOOL)isFlipped {
    return YES;
}

// Ponder is never the active app here, so the first click has to count.
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    return YES;
}

- (void)clicked:(id)sender {
    // Both states share the corner, so the second half of a double-click would
    // undo the first.
    NSEvent *event = NSApp.currentEvent;
    if (event.type == NSEventTypeLeftMouseUp && event.clickCount > 1) {
        return;
    }
    [self hideTooltip];
    ponderOverlayButtonDidClick(!self.overlayHidden);
}

- (void)setHovered:(BOOL)hovered {
    _hovered = hovered;
    // The tile is dimmed at rest so it stays out of the way of the game.
    self.alphaValue = self.overlayHidden && !hovered ? 0.72 : 1;
    self.needsDisplay = YES;
}

- (void)mouseEntered:(NSEvent *)event {
    self.hovered = YES;
    [self performSelector:@selector(showTooltip) withObject:nil afterDelay:ponderTooltipDelay];
}

- (void)mouseExited:(NSEvent *)event {
    self.hovered = NO;
    [self hideTooltip];
}

- (void)showTooltip {
    if (!self.window.visible || self.tooltipText.length == 0) {
        return;
    }
    if (ponderTooltipPanel == nil) {
        ponderTooltipPanel = ponderMakePanel([[PonderTooltipView alloc] initWithFrame:NSMakeRect(0, 0, 1, 1)]);
        ponderTooltipPanel.ignoresMouseEvents = YES;
    }
    PonderTooltipView *view = (PonderTooltipView *)ponderTooltipPanel.contentView;
    view.text = self.tooltipText;
    NSSize size = view.fittingSize;
    NSRect button = self.window.frame;
    [ponderTooltipPanel setFrame:NSMakeRect(
                                     NSMaxX(button) + ponderTooltipGap,
                                     round(NSMidY(button) - size.height / 2),
                                     size.width,
                                     size.height)
                         display:NO];
    view.needsDisplay = YES;
    ponderTooltipPanel.level = self.window.level;
    [ponderTooltipPanel orderFrontRegardless];
}

- (void)hideTooltip {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(showTooltip) object:nil];
    [ponderTooltipPanel orderOut:nil];
}

- (void)drawRect:(NSRect)dirtyRect {
    NSRect bounds = self.bounds;
    BOOL lit = self.hovered || self.highlighted;
    if (self.inHeader && !self.overlayHidden) {
        NSBezierPath *box = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(bounds, 0.5, 0.5)
                                                            xRadius:6
                                                            yRadius:6];
        [ponderColor(lit ? 0x3a3c40 : 0x202226, 1) setFill];
        [box fill];
        [ponderColor(0xffffff, 0.16) setStroke];
        [box stroke];
    } else {
        // Only the corner facing the game is rounded, like the panels.
        CGFloat right = NSMaxX(bounds) - 0.5, bottom = NSMaxY(bounds) - 0.5, radius = 10;
        NSBezierPath *tile = [NSBezierPath bezierPath];
        [tile moveToPoint:NSMakePoint(-1, -1)];
        [tile lineToPoint:NSMakePoint(right, -1)];
        [tile lineToPoint:NSMakePoint(right, bottom - radius)];
        [tile appendBezierPathWithArcFromPoint:NSMakePoint(right, bottom)
                                       toPoint:NSMakePoint(right - radius, bottom)
                                        radius:radius];
        [tile lineToPoint:NSMakePoint(-1, bottom)];
        [tile closePath];
        [ponderColor(lit ? 0x1c1f25 : 0x080a0e, 0.92) setFill];
        [tile fill];
        [ponderColor(0xffffff, 0.2) setStroke];
        [tile stroke];
        [ponderColor(0xf0a45b, 0.66) setFill];
        NSRectFillUsingOperation(NSMakeRect(0, 0, right, 1), NSCompositingOperationSourceOver);
    }

    CGFloat x = NSMidX(bounds), y = NSMidY(bounds);
    if (self.overlayHidden) {
        // The orbs of the app icon, as in the menu bar.
        [ponderColor(0xff8a24, 1) setFill];
        const CGFloat radius = 4;
        const NSPoint centers[] = {{x, y - 5}, {x - 5, y + 4}, {x + 5, y + 4}};
        for (size_t i = 0; i < 3; i++) {
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(
                centers[i].x - radius, centers[i].y - radius, 2 * radius, 2 * radius)] fill];
        }
        return;
    }
    NSBezierPath *chevron = [NSBezierPath bezierPath];
    [chevron moveToPoint:NSMakePoint(x + 2, y - 5)];
    [chevron lineToPoint:NSMakePoint(x - 3, y)];
    [chevron lineToPoint:NSMakePoint(x + 2, y + 5)];
    chevron.lineWidth = 1.6;
    chevron.lineCapStyle = NSLineCapStyleRound;
    chevron.lineJoinStyle = NSLineJoinStyleRound;
    [ponderColor(lit ? 0xffffff : 0xe6eaf0, 1) setStroke];
    [chevron stroke];
}

@end

static PonderOverlayButton *ponderButton(void) {
    return (PonderOverlayButton *)ponderButtonPanel.contentView;
}

// A windowed game keeps its title bar inside the reported frame. The button
// stays below it so the window's own buttons remain clickable.
static CGFloat ponderTitleBarHeight(NSRect gameFrame) {
    for (NSScreen *screen in NSScreen.screens) {
        NSRect bounds = screen.frame;
        // Beside a notch, a fullscreen window starts below the menu bar strip,
        // which is a few points taller than the safe area.
        CGFloat notch = screen.safeAreaInsets.top;
        CGFloat strip = notch > 0 ? notch + 8 : 0;
        if (NSMinX(gameFrame) == NSMinX(bounds) && NSWidth(gameFrame) == NSWidth(bounds) &&
            NSMinY(gameFrame) == NSMinY(bounds) &&
            NSHeight(gameFrame) >= NSHeight(bounds) - strip) {
            return 0; // Fullscreen.
        }
    }
    return NSHeight([NSWindow frameRectForContentRect:NSZeroRect styleMask:NSWindowStyleMaskTitled]);
}

static NSRect ponderButtonFrame(NSRect gameFrame) {
    PonderOverlayButton *button = ponderButton();
    CGFloat titleBar = ponderTitleBarHeight(gameFrame);
    CGFloat top = ponderButtonDraft ? round(NSHeight(gameFrame) * ponderDraftTop) : 0;
    CGFloat left = 0, size = ponderTileSize;
    if (button.inHeader && !button.overlayHidden) {
        left = ponderHeaderButtonLeft;
        size = ponderHeaderButtonSize;
        top += ponderHeaderButtonTop;
    }
    top = MAX(top, titleBar);
    return NSMakeRect(NSMinX(gameFrame) + left, NSMaxY(gameFrame) - top - size, size, size);
}

void ponderOverlayButtonConfigure(bool overlayHidden, bool draft, bool inHeader, NSString *tooltip) {
    if (ponderButtonPanel == nil) {
        ponderButtonPanel = ponderMakePanel(
            [[PonderOverlayButton alloc] initWithFrame:NSMakeRect(0, 0, ponderTileSize, ponderTileSize)]);
        // Not redundant: a see-through window left at the default takes clicks
        // only where its pixels are opaque enough. Once set, all of it does.
        ponderButtonPanel.ignoresMouseEvents = NO;
    }
    PonderOverlayButton *button = ponderButton();
    if (button.overlayHidden != overlayHidden) {
        [button hideTooltip];
    }
    ponderButtonDraft = draft;
    button.overlayHidden = overlayHidden;
    button.inHeader = inHeader;
    button.tooltipText = tooltip;
    button.accessibilityLabel = overlayHidden ? @"Show overlay" : @"Hide overlay";
}

void ponderOverlayButtonPlace(NSRect gameFrame, CGWindowLevel level) {
    PonderOverlayButton *button = ponderButton();
    NSRect frame = ponderButtonFrame(gameFrame);
    if (!NSEqualRects(frame, ponderButtonPanel.frame)) {
        [ponderButtonPanel setFrame:frame display:YES];
    }
    ponderButtonPanel.level = level;
    [ponderButtonPanel orderFrontRegardless];
    // The button can appear, move, or resize under a still cursor, which
    // sends no enter or exit event.
    BOOL hovered = NSPointInRect(NSEvent.mouseLocation, frame);
    button.hovered = hovered;
    if (!hovered) {
        [button hideTooltip];
    }
}

void ponderOverlayButtonOrderOut(void) {
    if (ponderButtonPanel == nil) {
        return;
    }
    [ponderButton() hideTooltip];
    ponderButton().hovered = NO;
    [ponderButtonPanel orderOut:nil];
}
