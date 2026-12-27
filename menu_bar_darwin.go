//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#include <stdlib.h>
#include "menu_bar_darwin.h"
*/
import "C"

import "unsafe"

// Ponder owns its NSStatusItem instead of using the Wails system tray: the
// dropdown's switches are custom views (title, status, and an NSSwitch), which
// Wails menus cannot host.
const menuBarSupported = true

// menuBarCreate installs the status item. Main thread only. The native side
// copies the icon bytes before returning; render picks one per tracking state.
func menuBarCreate(onIcon, offIcon []byte, title, overlayTitle, openLabel, quitLabel string) {
	cTitle, cOverlay := C.CString(title), C.CString(overlayTitle)
	cOpen, cQuit := C.CString(openLabel), C.CString(quitLabel)
	defer C.free(unsafe.Pointer(cTitle))
	defer C.free(unsafe.Pointer(cOverlay))
	defer C.free(unsafe.Pointer(cOpen))
	defer C.free(unsafe.Pointer(cQuit))
	C.ponderMenuBarCreate(
		unsafe.Pointer(&onIcon[0]), C.int(len(onIcon)),
		unsafe.Pointer(&offIcon[0]), C.int(len(offIcon)),
		cTitle, cOverlay, cOpen, cQuit,
	)
}

// menuBarRender updates the status item in place. Main thread only.
func menuBarRender(s menuBarStatus) {
	cStatus := C.CString(s.statusLine())
	cIndicator, cTooltip := C.CString(s.indicator), C.CString(s.tooltip())
	cUpdate := C.CString(s.update)
	defer C.free(unsafe.Pointer(cStatus))
	defer C.free(unsafe.Pointer(cIndicator))
	defer C.free(unsafe.Pointer(cTooltip))
	defer C.free(unsafe.Pointer(cUpdate))
	C.ponderMenuBarRender(cStatus, C.bool(s.on), C.bool(s.canToggle), cIndicator, cTooltip, cUpdate)
}

// menuBarRenderOverlay updates the overlay switch in place. Main thread only.
func menuBarRenderOverlay(on bool, status string) {
	cStatus := C.CString(status)
	defer C.free(unsafe.Pointer(cStatus))
	C.ponderMenuBarRenderOverlay(C.bool(on), cStatus)
}

// Native actions arrive on the main thread. Handlers may block (StopLive
// waits for the tailer) or call application.InvokeSync, so run them elsewhere.

//export ponderMenuBarDidToggleOverlay
func ponderMenuBarDidToggleOverlay(on C.bool) { go menuBarActions.overlay(bool(on)) }

//export ponderMenuBarDidToggle
func ponderMenuBarDidToggle(on C.bool) { go menuBarActions.toggle(bool(on)) }

//export ponderMenuBarDidOpenUpdate
func ponderMenuBarDidOpenUpdate() { go menuBarActions.openUpdate() }

//export ponderMenuBarDidOpen
func ponderMenuBarDidOpen() { go menuBarActions.open() }

//export ponderMenuBarDidQuit
func ponderMenuBarDidQuit() { go menuBarActions.quit() }
