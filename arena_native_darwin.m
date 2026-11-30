#import <Cocoa/Cocoa.h>

#include <stdlib.h>
#include <string.h>

#import "arena_native_darwin.h"

// Launch Services knows every copy of Arena macOS has seen, whichever store
// installed it, so this beats probing a fixed list of folders.
//
// Go calls this from whatever thread runs the HTTP handler. Those threads
// have no autorelease pool and live for the whole process, so the pool here
// is what frees the Foundation objects each call creates.
char *ponderArenaLocate(const char *rawBundleID, bool *running) {
    *running = false;
    if (rawBundleID == NULL) {
        return NULL;
    }
    @autoreleasepool {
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
        // fileSystemRepresentation points into an autoreleased buffer, so
        // copy it before the pool drains.
        const char *path = [[url path] fileSystemRepresentation];
        return path == NULL ? NULL : strdup(path);
    }
}
