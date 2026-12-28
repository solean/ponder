#ifndef PONDER_ARENA_NATIVE_DARWIN_H
#define PONDER_ARENA_NATIVE_DARWIN_H

#include <stdbool.h>

// ponderArenaLocate returns the app bundle path Launch Services has for the
// bundle ID, or NULL. The caller frees it. running reports whether an
// instance is open.
char *ponderArenaLocate(const char *bundleID, bool *running);

#endif
