package db

import (
	"errors"
	"io/fs"
	"syscall"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// OpenFailure says why a database couldn't be opened, in terms of what the
// user can do about it.
type OpenFailure string

const (
	// OpenFailureNewer: a newer Ponder migrated it; see NewerSchemaError.
	OpenFailureNewer OpenFailure = "newer"
	// OpenFailureLegacy: it predates schema versioning; see LegacySchemaError.
	OpenFailureLegacy OpenFailure = "legacy"
	// OpenFailureDamaged: the file is corrupt, or isn't a database.
	OpenFailureDamaged OpenFailure = "damaged"
	// OpenFailureStorage: the file or its folder can't be reached or written.
	OpenFailureStorage OpenFailure = "storage"
	OpenFailureFull    OpenFailure = "full"
	// OpenFailureBusy: another program holds a lock on it.
	OpenFailureBusy    OpenFailure = "busy"
	OpenFailureUnknown OpenFailure = "unknown"
)

// ClassifyOpenFailure sorts an error from preparing the database's folder,
// Open or Init.
func ClassifyOpenFailure(err error) OpenFailure {
	var newer *NewerSchemaError
	var legacy *LegacySchemaError
	switch {
	case errors.As(err, &newer):
		return OpenFailureNewer
	case errors.As(err, &legacy):
		return OpenFailureLegacy
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return OpenFailureFull
	}

	var sqliteErr *sqlite.Error
	if errors.As(err, &sqliteErr) {
		// The low byte is the primary code; the rest narrows it down.
		switch sqliteErr.Code() & 0xff {
		case sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB:
			return OpenFailureDamaged
		case sqlite3.SQLITE_FULL:
			return OpenFailureFull
		case sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED:
			return OpenFailureBusy
		case sqlite3.SQLITE_CANTOPEN, sqlite3.SQLITE_READONLY, sqlite3.SQLITE_PERM, sqlite3.SQLITE_IOERR:
			return OpenFailureStorage
		}
		return OpenFailureUnknown
	}

	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return OpenFailureStorage
	}
	return OpenFailureUnknown
}
