// Package checkpoint shares the parser's on-disk format with database maintenance.
package checkpoint

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"
)

const Version = 1

// Decode reads a plain or compressed checkpoint. Callers can request just
// the fields they need without constructing full replay state.
func Decode(data string, dest any) bool {
	payload := []byte(data)
	if packed, ok := strings.CutPrefix(data, "gzip:"); ok {
		compressed, err := base64.StdEncoding.DecodeString(packed)
		if err != nil {
			return false
		}
		reader, err := gzip.NewReader(bytes.NewReader(compressed))
		if err != nil {
			return false
		}
		defer reader.Close()
		if payload, err = io.ReadAll(reader); err != nil {
			return false
		}
	}
	return json.Unmarshal(payload, dest) == nil
}

// DeletedMatches recognizes late messages across restarts and log rotation
// without retaining the Arena IDs themselves.
type DeletedMatches map[string]bool

func matchHash(id string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(id)))
	return hex.EncodeToString(sum[:])
}

func (d DeletedMatches) Add(id string) {
	if strings.TrimSpace(id) != "" {
		d[matchHash(id)] = true
	}
}

func (d DeletedMatches) Contains(id string) bool {
	return len(d) != 0 && id != "" && d[matchHash(id)]
}
