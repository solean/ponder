//go:build darwin && cgo

#import <Cocoa/Cocoa.h>

#import "activation_policy_darwin.h"

// Accessory hides the Dock icon and Cmd-Tab entry; regular restores them.
// Called on the main thread only.
void ponderSetActivationPolicy(bool accessory) {
    NSApplicationActivationPolicy policy = accessory
        ? NSApplicationActivationPolicyAccessory
        : NSApplicationActivationPolicyRegular;
    if ([NSApp activationPolicy] != policy) {
        [NSApp setActivationPolicy:policy];
    }
}
