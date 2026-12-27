//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework QuartzCore
#include <stdlib.h>
#include "overlay_button_darwin.h"
*/
import "C"

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const overlayButtonSupported = true

// renderOverlayButton applies the button's state and places it again. Like the
// overlay, the button is only on screen while the target app is frontmost, and
// follows focus changes natively.
func renderOverlayButton(targetBundleID string, s overlayButtonState) {
	cBundleID, cShortcut := C.CString(targetBundleID), C.CString(s.shortcut)
	defer C.free(unsafe.Pointer(cBundleID))
	defer C.free(unsafe.Pointer(cShortcut))
	application.InvokeSync(func() {
		C.ponderOverlaySetButton(
			cBundleID,
			C.bool(s.enabled),
			C.bool(s.draft),
			cShortcut,
		)
	})
}

// Clicks arrive on the main thread; the handler waits for that thread to
// update the menus, so run it elsewhere.
//
//export ponderOverlayButtonDidClick
func ponderOverlayButtonDidClick(hide C.bool) { go overlayButtonClicked(bool(hide)) }
