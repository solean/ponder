//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#include <stdbool.h>
bool ponderSetAppIcon(const void *bytes, int length);
*/
import "C"

import (
	"embed"
	"fmt"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const appIconSupported = true

// These are padded Icon Composer renders, matching the system Dock margins.
//
//go:embed build/appicon-macos.png build/appicon-*-macos.png
var appIcons embed.FS

func setAppIcon(appearance string) error {
	name := "build/appicon-" + appearance + "-macos.png"
	if appearance == "white" {
		name = "build/appicon-macos.png"
	}
	data, err := appIcons.ReadFile(name)
	if err != nil {
		return fmt.Errorf("load app icon: %w", err)
	}
	var applied bool
	application.InvokeSync(func() {
		applied = bool(C.ponderSetAppIcon(unsafe.Pointer(&data[0]), C.int(len(data))))
	})
	if !applied {
		return fmt.Errorf("could not load the %s app icon", appearance)
	}
	return nil
}
