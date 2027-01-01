//go:build !darwin || !cgo

package appstate

import "fmt"

func GetAutostartStatus() AutostartStatus {
	return AutostartStatus{Supported: false, Note: "launch at login needs a macOS build with cgo"}
}

func SetAutostart(enabled bool) (AutostartStatus, error) {
	return GetAutostartStatus(), fmt.Errorf("launch at login is not supported on this platform")
}

func RepairAutostart() error { return nil }
