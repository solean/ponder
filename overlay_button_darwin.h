#ifndef PONDER_OVERLAY_BUTTON_DARWIN_H
#define PONDER_OVERLAY_BUTTON_DARWIN_H

#include <stdbool.h>

// Main thread only. ponderOverlaySetButton turns the show/hide button on and
// binds it to the target application, or turns it off when enabled is false.
// overlay_native_darwin.m implements it, next to the focus tracking it shares
// with the overlay window.
void ponderOverlaySetButton(
    const char *targetBundleID,
    bool enabled,
    bool draft,
    const char *shortcut
);

#ifdef __OBJC__
#import <Cocoa/Cocoa.h>

void ponderOverlayButtonConfigure(bool overlayHidden, bool draft, NSString *shortcut);
void ponderOverlayButtonSetOverlayHidden(bool hidden);
void ponderOverlayButtonPlace(NSRect gameFrame, CGWindowLevel level);
void ponderOverlayButtonOrderOut(void);
#endif

#endif
