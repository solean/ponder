//go:build !darwin

package appstate

import "runtime"

func osVersion() string {
	return runtime.GOOS
}

// OSVersion is the operating system's name and version, or "" when unknown.
func OSVersion() string { return osVersion() }
