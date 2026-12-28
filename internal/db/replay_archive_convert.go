package db

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"reflect"
)

// convertReplayArchives rewrites archives still in the version 1 format as
// version 2. The archive is the only lasting copy of a replay (Arena keeps only
// its two latest logs), so each converted archive is decoded and compared with
// the original before it replaces it, and any archive that can't be converted
// exactly stays as it was and is tried again on the next pass.
//
// The caller must not hold the write slot. It is taken only to store each
// result, so log ingest waits for one row update at most. With yieldToMatches,
// the pass stops as soon as a match is in progress and reports paused; the
// next pass carries on where it stopped.
func (s *Store) convertReplayArchives(ctx context.Context, yieldToMatches bool) (converted int, paused bool, err error) {
	matchIDs, err := s.listVersion1ReplayArchives(ctx)
	if err != nil {
		return 0, false, err
	}
	failed := 0
	defer func() {
		if failed > 0 {
			log.Printf("db: kept %d replay archives in the old format because they could not be converted", failed)
		}
	}()
	for _, matchID := range matchIDs {
		if err := ctx.Err(); err != nil {
			return converted, false, err
		}
		if yieldToMatches {
			unfinished, err := s.hasRecentUnfinishedMatch(ctx)
			if err != nil {
				return converted, false, err
			}
			if unfinished {
				return converted, true, nil
			}
		}

		var original []byte
		if err := s.db.QueryRowContext(ctx, `
			SELECT payload_zstd FROM match_replay_archives WHERE match_id = ?
		`, matchID).Scan(&original); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue // Deleted since the list was read.
			}
			return converted, false, fmt.Errorf("load replay archive %d to convert: %w", matchID, err)
		}
		replacement, err := convertReplayArchive(original)
		if err != nil {
			failed++
			log.Printf("db: convert replay archive for match %d: %v", matchID, err)
			continue
		}
		stored, err := s.storeConvertedReplayArchive(ctx, matchID, original, replacement)
		if err != nil {
			return converted, false, err
		}
		if stored {
			converted++
		}
	}
	// The VACUUM that follows blocks ingest, so a match that began during the
	// last conversion defers that too.
	if converted > 0 && yieldToMatches {
		paused, err = s.hasRecentUnfinishedMatch(ctx)
	}
	return converted, paused, err
}

func (s *Store) listVersion1ReplayArchives(ctx context.Context) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT match_id FROM match_replay_archives WHERE schema_version = ? ORDER BY match_id
	`, replayArchiveVersionFullFrames)
	if err != nil {
		return nil, fmt.Errorf("list replay archives to convert: %w", err)
	}
	defer rows.Close()
	var matchIDs []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan replay archive to convert: %w", err)
		}
		matchIDs = append(matchIDs, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate replay archives to convert: %w", err)
	}
	return matchIDs, nil
}

// storeConvertedReplayArchive replaces an archive unless it changed while it
// was being converted, which a later pass picks up. updated_at stays as it was:
// the replay is the same, and a newer time would have the match's analytics
// derived again.
func (s *Store) storeConvertedReplayArchive(ctx context.Context, matchID int64, original, replacement []byte) (bool, error) {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return false, err
	}
	defer release()
	result, err := s.db.ExecContext(ctx, `
		UPDATE match_replay_archives SET schema_version = ?, payload_zstd = ?
		WHERE match_id = ? AND payload_zstd = ?
	`, replayArchiveVersionSharedObjects, replacement, matchID, original)
	if err != nil {
		return false, fmt.Errorf("store converted replay archive %d: %w", matchID, err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("store converted replay archive %d: %w", matchID, err)
	}
	return changed > 0, nil
}

// convertReplayArchive returns the version 2 form of a version 1 archive, or an
// error if decoding it again would not give exactly the same frames.
func convertReplayArchive(original []byte) ([]byte, error) {
	raw, err := getZstdDecoder().DecodeAll(original, nil)
	if err != nil {
		return nil, fmt.Errorf("decompress: %w", err)
	}
	// A field this build doesn't know would be dropped without a trace, so
	// refuse it here even though loading a replay ignores it.
	var before replayArchivePayload
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&before); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	if before.SchemaVersion != replayArchiveVersionFullFrames {
		return nil, fmt.Errorf("payload is version %d, want %d", before.SchemaVersion, replayArchiveVersionFullFrames)
	}
	frames := before.expandedFrames()

	replacement, err := encodeReplayArchive(frames)
	if err != nil {
		return nil, err
	}
	after, err := decodeReplayArchive(replacement)
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(frames, after.expandedFrames()) {
		return nil, errors.New("the converted replay differs from the original")
	}
	return replacement, nil
}
