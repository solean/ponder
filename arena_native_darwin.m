#import <Cocoa/Cocoa.h>

#include <stdlib.h>
#include <string.h>

#import "arena_native_darwin.h"

// Launch Services knows every copy of Arena macOS has seen, whichever store
// installed it, so this beats probing a fixed list of folders.
char *ponderArenaLocate(const char *rawBundleID, bool *running) {
    *running = false;
    if (rawBundleID == NULL) {
        return NULL;
    }
    NSString *bundleID = [NSString stringWithUTF8String:rawBundleID];
    NSArray<NSRunningApplication *> *instances =
        [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleID];
    *running = [instances count] > 0;

    NSURL *url = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:bundleID];
    if (url == nil && *running) {
        url = [[instances firstObject] bundleURL];
    }
    if (url == nil || ![url isFileURL]) {
        return NULL;
    }
    const char *path = [[url path] fileSystemRepresentation];
    return path == NULL ? NULL : strdup(path);
}
