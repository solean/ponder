//go:build !production

package main

import (
	"bytes"
	"io"
	"log"
	"log/slog"
)

// setupLogging leaves development builds logging to the terminal, minus one
// harmless message (see viteIdleFilter). The nil logger keeps Wails' own
// colored dev logger, and there is no log directory.
func setupLogging() (*slog.Logger, string) {
	log.SetOutput(viteIdleFilter{log.Writer()})
	return nil, ""
}

// viteIdleMessage is how net/http logs Vite closing an unused connection.
var viteIdleMessage = []byte(`Unsolicited response received on idle HTTP channel starting with "HTTP/1.1 400 Bad Request\r\n\r\n"; err=`)

// viteIdleFilter drops viteIdleMessage. Wails' dev proxy pools connections to
// Vite, and Vite answers one that never carried a request with a bare 400
// before closing it, so each page load logs a burst of these a minute later.
// The log package makes one Write call per message.
type viteIdleFilter struct{ out io.Writer }

func (f viteIdleFilter) Write(p []byte) (int, error) {
	if bytes.Contains(p, viteIdleMessage) {
		return len(p), nil
	}
	return f.out.Write(p)
}
