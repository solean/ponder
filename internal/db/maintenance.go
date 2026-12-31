package db

import (
	"context"
	"fmt"
)

// VACUUM rewrites the whole file while holding the write slot, so live
// tracking stalls for as long as it runs. Only pay that when the free pages it
// would hand back are both sizeable and a meaningful share of the file.
const (
	vacuumMinFreeBytes    = 16 << 20
	vacuumMinFreeFraction = 0.10
)

// appMetadataReplayEncoderLevelKey records which zstd level existing replay
// archives were written with, so the one-time recompress pass runs only once.
const appMetadataReplayEncoderLevelKey = "replay_archive_encoder_level"
const replayEncoderLevelBest = "best"

// MaintenanceResult reports what a maintenance pass reclaimed.
type MaintenanceResult struct {
	ReplaysArchived      int
	ArchivesRecompressed int
	ArchivesConverted    int
	RawEventsPruned      int64
	AnalyticsRefreshed   int
	Vacuumed             bool
	// Paused means a match began before every archive was converted, so another
	// pass should follow soon.
	Paused bool
}

// RunMaintenance performs the periodic space and hygiene work in one pass:
// compacts finished-match replay rows into archives, recompresses archives
// written at the old zstd level (once), prunes raw events nothing reads,
// backfills draft metadata, converts archives in an old format, then truncates
// the WAL and, if enough of the file is free pages, VACUUMs so the space
// returns to the filesystem.
func (s *Store) RunMaintenance(ctx context.Context) (MaintenanceResult, error) {
	return s.runMaintenance(ctx, false)
}

func (s *Store) runMaintenance(ctx context.Context, yieldToMatches bool) (MaintenanceResult, error) {
	result := MaintenanceResult{}
	if err := s.tidyRecords(ctx, &result); err != nil {
		return result, err
	}

	// Converting every archive of a large database takes minutes, so this step
	// takes the write slot only while it stores each one.
	converted, paused, err := s.convertReplayArchives(ctx, yieldToMatches)
	result.ArchivesConverted = converted
	result.Paused = paused
	if err != nil || paused {
		return result, err
	}

	// Checked on every pass, because the pass that freed the space may have been
	// paused before it got here.
	vacuumed, err := s.returnFreeSpace(ctx)
	result.Vacuumed = vacuumed
	return result, err
}

// tidyRecords does the maintenance steps that hold the write slot throughout.
func (s *Store) tidyRecords(ctx context.Context, result *MaintenanceResult) error {
	// Maintenance and log ingest are the two long write workloads; serialize
	// against ingest so neither aborts the other with SQLITE_BUSY.
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return err
	}
	defer release()

	archived, err := s.CompactMatchReplays(ctx)
	result.ReplaysArchived = archived
	if err != nil {
		return err
	}

	recompressed, err := s.recompressReplayArchivesOnce(ctx)
	result.ArchivesRecompressed = recompressed
	if err != nil {
		return err
	}

	pruned, err := s.PruneRawEvents(ctx)
	result.RawEventsPruned = pruned
	if err != nil {
		return err
	}

	if err := s.RepairDraftDataFromRawEvents(ctx); err != nil {
		return err
	}
	if err := s.RepairEventRunInstances(ctx); err != nil {
		return err
	}

	refreshed, err := s.RefreshPendingMatchAnalytics(ctx)
	result.AnalyticsRefreshed = refreshed
	return err
}

// returnFreeSpace hands freed space back to the filesystem, and reports
// whether that took a VACUUM.
func (s *Store) returnFreeSpace(ctx context.Context) (vacuumed bool, err error) {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return false, err
	}
	defer release()

	vacuum, err := s.vacuumWorthwhile(ctx)
	if err != nil {
		return false, err
	}
	if vacuum {
		if _, err := s.db.ExecContext(ctx, `VACUUM`); err != nil {
			return false, fmt.Errorf("vacuum after maintenance: %w", err)
		}
	}
	// Hand freed WAL pages back to the filesystem too; busy is fine, the
	// next checkpoint will pick it up.
	var busy, logFrames, checkpointed int64
	_ = s.db.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logFrames, &checkpointed)
	return vacuum, nil
}

// RunMaintenanceIfIdle runs a maintenance pass unless a match may still be in
// progress, so periodic passes never compete with in-game ingest. ran is false
// when the pass was skipped; the caller should try again later.
func (s *Store) RunMaintenanceIfIdle(ctx context.Context) (result MaintenanceResult, ran bool, err error) {
	unfinished, err := s.hasRecentUnfinishedMatch(ctx)
	if err != nil {
		return result, false, err
	}
	if unfinished {
		return result, false, nil
	}
	result, err = s.runMaintenance(ctx, true)
	return result, true, err
}

// vacuumWorthwhile reports whether the free pages left by deletes are worth a
// full VACUUM. Deleted rows land on the freelist and are reused by later
// inserts, so a small freelist costs nothing to keep.
func (s *Store) vacuumWorthwhile(ctx context.Context) (bool, error) {
	var pageSize, pageCount, freePages int64
	if err := s.db.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&pageSize); err != nil {
		return false, fmt.Errorf("read page size: %w", err)
	}
	if err := s.db.QueryRowContext(ctx, `PRAGMA page_count`).Scan(&pageCount); err != nil {
		return false, fmt.Errorf("read page count: %w", err)
	}
	if err := s.db.QueryRowContext(ctx, `PRAGMA freelist_count`).Scan(&freePages); err != nil {
		return false, fmt.Errorf("read freelist count: %w", err)
	}
	return shouldVacuum(freePages, pageCount, pageSize), nil
}

func shouldVacuum(freePages, pageCount, pageSize int64) bool {
	if pageCount <= 0 || freePages <= 0 {
		return false
	}
	if freePages*pageSize < vacuumMinFreeBytes {
		return false
	}
	return float64(freePages)/float64(pageCount) >= vacuumMinFreeFraction
}

// recompressReplayArchivesOnce rewrites every replay archive with the current
// zstd encoder level the first time it runs, then records that in
// app_metadata so later maintenance passes skip it.
func (s *Store) recompressReplayArchivesOnce(ctx context.Context) (int, error) {
	var level string
	err := s.db.QueryRowContext(ctx, `
		SELECT value FROM app_metadata WHERE key = ?
	`, appMetadataReplayEncoderLevelKey).Scan(&level)
	if err == nil && level == replayEncoderLevelBest {
		return 0, nil
	}

	rows, err := s.db.QueryContext(ctx, `SELECT match_id FROM match_replay_archives ORDER BY match_id ASC`)
	if err != nil {
		return 0, fmt.Errorf("list replay archives for recompress: %w", err)
	}
	matchIDs := make([]int64, 0)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan replay archive id: %w", err)
		}
		matchIDs = append(matchIDs, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, fmt.Errorf("iterate replay archive ids: %w", err)
	}
	rows.Close()

	recompressed := 0
	for _, matchID := range matchIDs {
		if err := ctx.Err(); err != nil {
			return recompressed, err
		}
		var compressed []byte
		if err := s.db.QueryRowContext(ctx, `
			SELECT payload_zstd FROM match_replay_archives WHERE match_id = ?
		`, matchID).Scan(&compressed); err != nil {
			return recompressed, fmt.Errorf("load replay archive %d for recompress: %w", matchID, err)
		}
		raw, err := getZstdDecoder().DecodeAll(compressed, nil)
		if err != nil {
			return recompressed, fmt.Errorf("decompress replay archive %d: %w", matchID, err)
		}
		reencoded := getZstdEncoder().EncodeAll(raw, nil)
		if len(reencoded) >= len(compressed) {
			continue
		}
		if _, err := s.db.ExecContext(ctx, `
			UPDATE match_replay_archives SET payload_zstd = ?, updated_at = ? WHERE match_id = ?
		`, reencoded, nowUTC(), matchID); err != nil {
			return recompressed, fmt.Errorf("update replay archive %d: %w", matchID, err)
		}
		recompressed++
	}

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO app_metadata (key, value, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET
			value = excluded.value,
			updated_at = excluded.updated_at
	`, appMetadataReplayEncoderLevelKey, replayEncoderLevelBest, nowUTC()); err != nil {
		return recompressed, fmt.Errorf("record replay encoder level: %w", err)
	}

	return recompressed, nil
}
