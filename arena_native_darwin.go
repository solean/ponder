//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#include <stdlib.h>
#include "arena_native_darwin.h"
*/
import "C"

import (
	"unsafe"

	"github.com/solean/ponder/internal/appstate"
)

// locateArena asks Launch Services for Arena, falling back to the usual
// install folders if it has no record.
func locateArena() appstate.ArenaStatus {
	cBundleID := C.CString(mtgaBundleID)
	defer C.free(unsafe.Pointer(cBundleID))

	var running C.bool
	cPath := C.ponderArenaLocate(cBundleID, &running)
	isRunning := bool(running)
	if cPath == nil {
		status := appstate.LocateArena()
		status.Running = &isRunning
		return status
	}
	defer C.free(unsafe.Pointer(cPath))
	return appstate.ArenaStatus{
		Installed: true,
		AppPath:   C.GoString(cPath),
		Running:   &isRunning,
		CanLaunch: true,
	}
}
