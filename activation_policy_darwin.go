//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#include "activation_policy_darwin.h"
*/
import "C"

// setNativeActivationPolicy must run on the main thread; the arbiter calls it
// through application.InvokeSync.
func setNativeActivationPolicy(accessory bool) {
	C.ponderSetActivationPolicy(C.bool(accessory))
}
