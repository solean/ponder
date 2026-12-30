package appstate

import (
	"context"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
)

// DataFileResult reports a backup, restore, export, or delete. Path is the
// file the user chose; SafetyBackupPath is the copy of the previous data that
// a restore or delete left in the backups folder.
type DataFileResult struct {
	Path             string `json:"path,omitempty"`
	Rows             int    `json:"rows,omitempty"`
	SafetyBackupPath string `json:"safetyBackupPath,omitempty"`
	Status           Status `json:"status"`
}

// BackupDatabase writes a copy of the database to dest. It only reads, so
// live tracking keeps running.
func (s *Service) BackupDatabase(ctx context.Context, dest string) (DataFileResult, error) {
	if err := s.store.BackupTo(ctx, dest); err != nil {
		return DataFileResult{Status: s.Status()}, err
	}
	s.rememberDataFiles(dest, "")
	return DataFileResult{Path: dest, Status: s.Status()}, nil
}

// ExportData writes one dataset (db.ExportMatches, ...) to dest in format
// (db.ExportCSV or db.ExportJSON). The file appears only once it's complete.
func (s *Service) ExportData(ctx context.Context, dataset, format, dest string) (DataFileResult, error) {
	rows, err := writeFileAtomically(dest, func(w io.Writer) (int, error) {
		return s.store.Export(ctx, dataset, format, w)
	})
	if err != nil {
		return DataFileResult{Status: s.Status()}, err
	}
	s.rememberDataFiles(dest, "")
	return DataFileResult{Path: dest, Rows: rows, Status: s.Status()}, nil
}

// RestoreDatabase replaces all tracked data with the backup at src, after
// saving a safety copy of the current data. Live tracking pauses while the
// data is swapped and resumes after, reading any log lines the backup hadn't
// seen yet. src is copied and checked first, so one that can't be restored
// leaves tracking and the safety backups alone.
func (s *Service) RestoreDatabase(ctx context.Context, src string) (DataFileResult, error) {
	prepared, err := s.store.PrepareRestore(ctx, src)
	if err != nil {
		return DataFileResult{Status: s.Status()}, err
	}
	defer prepared.Close()
	// src can itself be the last safety backup, when undoing a restore.
	safety, err := s.replaceData(ctx, "before-restore", func() error {
		return prepared.Apply(ctx)
	}, src)
	if err != nil {
		return DataFileResult{SafetyBackupPath: safety, Status: s.Status()}, err
	}
	s.rememberDataFiles(src, safety)
	return DataFileResult{Path: src, SafetyBackupPath: safety, Status: s.Status()}, nil
}

// DeleteAllData clears all tracked history, after saving a safety copy of it.
// Settings, card caches, and log positions stay, so tracking resumes with only
// games played from now on.
func (s *Service) DeleteAllData(ctx context.Context) (DataFileResult, error) {
	safety, err := s.replaceData(ctx, "before-delete", func() error {
		return s.store.DeleteAllData(ctx)
	})
	if err != nil {
		return DataFileResult{SafetyBackupPath: safety, Status: s.Status()}, err
	}
	s.mu.Lock()
	s.lastImport = nil
	s.lastLiveActivity = nil
	s.mu.Unlock()
	s.rememberDataFiles("", safety)
	return DataFileResult{SafetyBackupPath: safety, Status: s.Status()}, nil
}

// replaceData runs change with live tracking stopped, after a safety backup.
// Once change succeeds, the earlier safety backups for reason are deleted,
// except any files named in keep; if it fails they all stay.
// Holding liveMu keeps tracking from being started meanwhile; tracking that
// was running starts again afterwards, even if change failed.
func (s *Service) replaceData(ctx context.Context, reason string, change func() error, keep ...string) (string, error) {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	wasRunning := s.liveDone != nil
	s.stopLive()

	safety, err := s.store.SafetyBackup(ctx, reason)
	if err != nil {
		err = fmt.Errorf("save a safety copy of the current data first: %w", err)
	} else if err = change(); err == nil {
		if pruneErr := s.store.PruneSafetyBackups(ctx, reason, append(keep, safety)...); pruneErr != nil {
			log.Printf("appstate: prune old safety backups: %v", pruneErr)
		}
	}

	if wasRunning && !s.liveClosed {
		if startErr := s.startLive(); startErr != nil {
			log.Printf("appstate: restart live tracking after %s: %v", reason, startErr)
		}
	}
	if err == nil && s.liveDataChanged != nil {
		s.liveDataChanged()
	}
	return safety, err
}

func (s *Service) rememberDataFiles(path, safety string) {
	s.mu.Lock()
	if path != "" {
		s.lastDataFile = path
	}
	if safety != "" {
		s.lastSafetyBackup = safety
	}
	s.mu.Unlock()
}

// writeFileAtomically writes through a temporary file beside dest and renames
// it into place, so a failed export never leaves a truncated file behind or
// clobbers the one the user chose to replace.
func writeFileAtomically(dest string, write func(io.Writer) (int, error)) (int, error) {
	file, err := os.CreateTemp(filepath.Dir(dest), "."+filepath.Base(dest)+"-*.partial")
	if err != nil {
		return 0, err
	}
	partial := file.Name()
	n, err := write(file)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Chmod(partial, 0o644)
	}
	if err == nil {
		err = os.Rename(partial, dest)
	}
	if err != nil {
		_ = os.Remove(partial)
		return n, err
	}
	return n, nil
}
