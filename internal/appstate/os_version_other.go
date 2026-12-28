//go:build !darwin

package appstate

import "runtime"

func osVersion() string {
	return runtime.GOOS
}
