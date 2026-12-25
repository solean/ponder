//go:build !darwin || !cgo

package main

// Only macOS has the native window the button needs.
const overlayButtonSupported = false

func renderOverlayButton(string, overlayButtonState) {}
