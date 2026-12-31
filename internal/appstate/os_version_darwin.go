package appstate

import (
	"sync"
	"syscall"
)

// osVersion is the macOS product version, e.g. "15.6.1", read once.
var osVersion = sync.OnceValue(func() string {
	v, err := syscall.Sysctl("kern.osproductversion")
	if err != nil {
		return ""
	}
	return "macOS " + v
})

// OSVersion is the operating system's name and version, or "" when unknown.
func OSVersion() string { return osVersion() }
