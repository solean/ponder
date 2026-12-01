//go:build !darwin || !cgo

package main

// Activation policies (Dock icon and Cmd-Tab presence) are macOS-only.
func setNativeActivationPolicy(bool) {}
