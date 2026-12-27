//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa -framework ApplicationServices -framework QuartzCore
#include <stdlib.h>
#include "overlay_native_darwin.h"
*/
import "C"

import (
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// overlayTargetRunning reports whether the tracked game is running at all. The
// overlay detaches when it is not, which also lets the Dock icon return unless
// the app is still hidden from a login launch.
func overlayTargetRunning(targetBundleID string) (running bool) {
	cBundleID := C.CString(targetBundleID)
	defer C.free(unsafe.Pointer(cBundleID))
	application.InvokeSync(func() {
		running = bool(C.ponderOverlayTargetRunning(cBundleID))
	})
	return running
}

// overlayTargetFrontmost reports whether the tracked game is the active app. It
// works while the overlay is detached.
func overlayTargetFrontmost(targetBundleID string) (frontmost bool) {
	cBundleID := C.CString(targetBundleID)
	defer C.free(unsafe.Pointer(cBundleID))
	application.InvokeSync(func() {
		frontmost = bool(C.ponderOverlayTargetFrontmost(cBundleID))
	})
	return frontmost
}

// attachOverlayWindow configures the overlay window and binds it to the target
// application. The window is only ordered in while that application is
// frontmost, so attaching does not necessarily make the overlay visible. The
// app runs under the accessory activation policy (no Dock icon) while the
// overlay is attached and not hidden.
func attachOverlayWindow(
	window application.Window,
	targetBundleID string,
) (configured bool, level int64, behavior uint64) {
	if window == nil {
		return false, 0, 0
	}
	cBundleID := C.CString(targetBundleID)
	defer C.free(unsafe.Pointer(cBundleID))
	var nativeLevel C.int64_t
	var nativeBehavior C.uint64_t
	application.InvokeSync(func() {
		// Already on the main thread: the arbiter applies the policy inline,
		// before the native side verifies it.
		appActivationPolicy.setOverlayAttached(true)
		configured = bool(C.ponderOverlayAttach(
			window.NativeWindow(),
			cBundleID,
			&nativeLevel,
			&nativeBehavior,
		))
		if !configured {
			appActivationPolicy.setOverlayAttached(false)
		}
	})
	return configured, int64(nativeLevel), uint64(nativeBehavior)
}

// syncOverlayWindow re-evaluates target focus and geometry, returning whether
// the overlay is on screen afterwards. Focus changes are handled natively as
// they happen; this only catches a game window that moved or changed display.
func syncOverlayWindow(window application.Window) (visible bool) {
	if window == nil {
		return false
	}
	application.InvokeSync(func() {
		visible = bool(C.ponderOverlaySync())
	})
	return visible
}

func detachOverlayWindow(window application.Window) {
	application.InvokeSync(func() {
		var nativeWindow unsafe.Pointer
		if window != nil {
			nativeWindow = window.NativeWindow()
		}
		C.ponderOverlayDetach(nativeWindow)
		appActivationPolicy.setOverlayAttached(false)
	})
}

// overlayHidesInPlace: a hidden overlay stays attached with its page loaded.
const overlayHidesInPlace = true

// setNativeOverlayHidden hides or shows the overlay at once, ahead of the
// monitor's next refresh. Main thread only.
func setNativeOverlayHidden(hidden bool) {
	if !hidden {
		appActivationPolicy.setOverlayHidden(false)
	}
	C.ponderOverlaySetHidden(C.bool(hidden))
}

// The overlay floats over a fullscreen game only under the accessory policy, so
// the Dock icon waits for the fade-out to finish.
//
//export ponderOverlayDidHide
func ponderOverlayDidHide() { appActivationPolicy.setOverlayHidden(true) }

func overlayPointerPosition(window application.Window) (x, y float64, supported bool) {
	if window == nil {
		return 0, 0, false
	}
	var nativeX, nativeY C.double
	application.InvokeSync(func() {
		supported = bool(C.ponderOverlayPointerPosition(window.NativeWindow(), &nativeX, &nativeY))
	})
	return float64(nativeX), float64(nativeY), supported
}
