#ifndef PONDER_AUTOSTART_DARWIN_H
#define PONDER_AUTOSTART_DARWIN_H

#include <stdbool.h>

// Returns the SMAppServiceStatus of the app's bundled login agent.
int ponderLoginAgentStatus(const char *plistName);
// On failure, *errorOut holds a malloc'd message the caller frees.
bool ponderLoginAgentRegister(const char *plistName, char **errorOut);
bool ponderLoginAgentUnregister(const char *plistName, char **errorOut);
void ponderOpenLoginItemsSettings(void);

#endif
