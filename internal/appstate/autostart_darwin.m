//go:build darwin && cgo

#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>
#include <stdlib.h>
#include <string.h>

#import "autostart_darwin.h"

static SMAppService *loginAgent(const char *plistName) {
    return [SMAppService agentServiceWithPlistName:[NSString stringWithUTF8String:plistName]];
}

static void copyError(NSError *error, char **errorOut) {
    if (errorOut == NULL) {
        return;
    }
    NSString *message = error.localizedDescription ?: @"unknown error";
    *errorOut = strdup([[NSString stringWithFormat:@"%@ (%@ %ld)", message, error.domain, (long)error.code] UTF8String]);
}

int ponderLoginAgentStatus(const char *plistName) {
    @autoreleasepool {
        return (int)loginAgent(plistName).status;
    }
}

bool ponderLoginAgentRegister(const char *plistName, char **errorOut) {
    @autoreleasepool {
        NSError *error = nil;
        if ([loginAgent(plistName) registerAndReturnError:&error]) {
            return true;
        }
        copyError(error, errorOut);
        return false;
    }
}

bool ponderLoginAgentUnregister(const char *plistName, char **errorOut) {
    @autoreleasepool {
        NSError *error = nil;
        if ([loginAgent(plistName) unregisterAndReturnError:&error]) {
            return true;
        }
        copyError(error, errorOut);
        return false;
    }
}

void ponderOpenLoginItemsSettings(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [SMAppService openSystemSettingsLoginItems];
    });
}
