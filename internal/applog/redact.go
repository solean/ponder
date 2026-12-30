package applog

import (
	"bytes"
	"regexp"
)

// Copied diagnostics follow the same rules; see web/src/lib/diagnostics.ts.
var (
	userDirPattern = regexp.MustCompile(`/[Uu]sers/([^/\s"'\\:;,)\]}>]+)`)
	// A volume name can contain spaces, so it runs to the next slash if there
	// is one.
	volumePattern = regexp.MustCompile(`/[Vv]olumes/(?:[^/\n":]+/|[^/\s"'\\:;,)\]}>]+)`)
)

// redact removes account and drive names from the paths in a log entry, since
// users attach these logs to public bug reports. home and any other user's
// folder become "~", and external drives become "/Volumes/<volume>".
func redact(entry []byte, home string) []byte {
	// Network and relocated home folders aren't always under /Users.
	if len(home) > 1 {
		entry = bytes.ReplaceAll(entry, []byte(home+"/"), []byte("~/"))
	}
	entry = userDirPattern.ReplaceAllFunc(entry, func(match []byte) []byte {
		if bytes.EqualFold(match[len("/Users/"):], []byte("Shared")) {
			return match
		}
		return []byte("~")
	})
	return volumePattern.ReplaceAllFunc(entry, func(match []byte) []byte {
		if bytes.HasSuffix(match, []byte("/")) {
			return []byte("/Volumes/<volume>/")
		}
		return []byte("/Volumes/<volume>")
	})
}
