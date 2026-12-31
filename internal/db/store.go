package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"
)

type Store struct {
	db *sql.DB
	// SQLite admits one writer at a time. Log ingest, maintenance, and page
	// cache/analytics writes take turns here instead of racing busy_timeout.
	// Waiting before acquiring a SQL connection also leaves the pool free
	// for readers while a long background write is running.
	writeGate chan struct{}
	// cardFaceSource resolves alternate faces when counting physical cards.
	cardFaceSource atomic.Pointer[CardFaceSource]
}

type IngestState struct {
	LogPath       string
	Offset        int64
	LineNo        int64
	FileSignature string
	ContextJSON   string
	Found         bool
}

const sqliteInClauseBatchSize = 900
const appMetadataPlayerNameKey = "player_name"

func NewStore(db *sql.DB) *Store {
	return &Store{db: db, writeGate: make(chan struct{}, 1)}
}

// AcquireWriter reserves the single write-workload slot, blocking until
// the current owner releases it or ctx is done. The returned release function
// must be called exactly once when the workload finishes.
func (s *Store) AcquireWriter(ctx context.Context) (func(), error) {
	select {
	case s.writeGate <- struct{}{}:
		return func() { <-s.writeGate }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func nowUTC() string {
	return utcTimestamp(time.Now())
}

// utcTimestamp renders a timestamp in the format every stored column uses.
// Comparisons against stored values are lexicographic, so a bound produced any
// other way (SQLite's datetime(), for instance) compares wrong.
func utcTimestamp(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func uniquePositiveInt64(values []int64) []int64 {
	if len(values) == 0 {
		return nil
	}

	out := make([]int64, 0, len(values))
	seen := make(map[int64]struct{}, len(values))
	for _, value := range values {
		if value <= 0 {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	return out
}

func int64Batches(values []int64, batchSize int) [][]int64 {
	values = uniquePositiveInt64(values)
	if len(values) == 0 {
		return nil
	}
	if batchSize <= 0 {
		batchSize = sqliteInClauseBatchSize
	}

	out := make([][]int64, 0, (len(values)+batchSize-1)/batchSize)
	for start := 0; start < len(values); start += batchSize {
		end := min(start+batchSize, len(values))
		out = append(out, values[start:end])
	}
	return out
}

func normalizeTS(ts string) string {
	ts = strings.TrimSpace(ts)
	if ts == "" {
		return ""
	}
	parsed, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		return ts
	}
	return parsed.UTC().Format(time.RFC3339Nano)
}

func (s *Store) BeginTx(ctx context.Context) (*sql.Tx, error) {
	return s.db.BeginTx(ctx, nil)
}

func (s *Store) GetIngestState(ctx context.Context, logPath string) (IngestState, error) {
	return s.getIngestState(ctx, logPath, true)
}

// GetIngestCursor avoids fetching the compressed context during idle polls.
func (s *Store) GetIngestCursor(ctx context.Context, logPath string) (IngestState, error) {
	return s.getIngestState(ctx, logPath, false)
}

// ListIngestCursors finds possible renamed logs without loading their contexts.
func (s *Store) ListIngestCursors(ctx context.Context) ([]IngestState, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT log_path, byte_offset, line_no, file_signature
		FROM ingest_state WHERE byte_offset > 0 AND file_signature <> '' ORDER BY byte_offset DESC`)
	if err != nil {
		return nil, fmt.Errorf("list ingest cursors: %w", err)
	}
	defer rows.Close()
	var states []IngestState
	for rows.Next() {
		state := IngestState{Found: true}
		if err := rows.Scan(&state.LogPath, &state.Offset, &state.LineNo, &state.FileSignature); err != nil {
			return nil, err
		}
		states = append(states, state)
	}
	return states, rows.Err()
}

func (s *Store) getIngestState(ctx context.Context, logPath string, withContext bool) (IngestState, error) {
	state := IngestState{LogPath: logPath}
	contextColumn := "''"
	if withContext {
		contextColumn = "COALESCE(context_json, '')"
	}
	err := s.db.QueryRowContext(ctx, `
		SELECT byte_offset, line_no, COALESCE(file_signature, ''), `+contextColumn+`
		FROM ingest_state
		WHERE log_path = ?
	`, logPath).Scan(&state.Offset, &state.LineNo, &state.FileSignature, &state.ContextJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return state, nil
	}
	if err != nil {
		return state, fmt.Errorf("get ingest_state: %w", err)
	}
	state.Found = true
	return state, nil
}

func (s *Store) SaveIngestState(
	ctx context.Context,
	tx *sql.Tx,
	logPath string,
	offset, lineNo int64,
	fileSignature string,
) error {
	return s.SaveIngestCheckpoint(ctx, tx, logPath, offset, lineNo, fileSignature, "", "")
}

// SaveIngestCheckpoint keeps parsed observations, the file cursor, and both
// per-log and cross-log interpretation state within one transaction.
func (s *Store) SaveIngestCheckpoint(ctx context.Context, tx *sql.Tx, logPath string, offset, lineNo int64, fileSignature, contextJSON, parserJSON string) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ingest_state (log_path, byte_offset, line_no, file_signature, context_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(log_path) DO UPDATE SET
			byte_offset = excluded.byte_offset,
			line_no = excluded.line_no,
			file_signature = excluded.file_signature,
			context_json = excluded.context_json,
			updated_at = excluded.updated_at
	`, logPath, offset, lineNo, fileSignature, contextJSON, nowUTC())
	if err != nil {
		return fmt.Errorf("save ingest_state: %w", err)
	}
	if parserJSON != "" {
		return saveParserCheckpoint(ctx, tx, parserJSON)
	}
	return nil
}

func saveParserCheckpoint(ctx context.Context, tx *sql.Tx, parserJSON string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO app_metadata (key, value, updated_at)
		VALUES ('parser_checkpoint', ?, ?) ON CONFLICT(key) DO UPDATE SET
		value = excluded.value, updated_at = excluded.updated_at`, parserJSON, nowUTC())
	if err != nil {
		return fmt.Errorf("save parser checkpoint: %w", err)
	}
	return nil
}

func (s *Store) ParserCheckpoint(ctx context.Context) (string, error) {
	var data string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM app_metadata WHERE key = 'parser_checkpoint'`).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("get parser checkpoint: %w", err)
	}
	return data, nil
}

// SavePlayerName records the latest player name and, when the account is
// known, that account's own name, which a later account cannot overwrite.
func (s *Store) SavePlayerName(ctx context.Context, tx *sql.Tx, personaID, playerName string) error {
	playerName = strings.TrimSpace(playerName)
	if playerName == "" {
		return nil
	}

	keys := []string{appMetadataPlayerNameKey}
	if personaID = strings.TrimSpace(personaID); personaID != "" {
		keys = append(keys, playerNameKey(personaID))
	}
	for _, key := range keys {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO app_metadata (key, value, updated_at)
			VALUES (?, ?, ?)
			ON CONFLICT(key) DO UPDATE SET
				value = excluded.value,
				updated_at = excluded.updated_at
		`, key, playerName, nowUTC())
		if err != nil {
			return fmt.Errorf("save player name: %w", err)
		}
	}
	return nil
}

func (s *Store) PlayerName(ctx context.Context) (string, error) {
	var playerName string
	err := s.db.QueryRowContext(ctx, `
		SELECT value
		FROM app_metadata
		WHERE key = ?
	`, appMetadataPlayerNameKey).Scan(&playerName)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("get player name: %w", err)
	}
	return strings.TrimSpace(playerName), nil
}

// rawEventPersistMethods lists the outgoing methods whose payloads
// RepairDraftDataFromRawEvents reads back. Everything else parses inline
// during ingest and would only occupy space, so it is never stored.
var rawEventPersistMethods = map[string]bool{
	"LogBusinessEvents":        true,
	"EventPlayerDraftMakePick": true,
	"DraftCompleteDraft":       true,
	"EventSetDeckV2":           true,
	"EventSetDeckV3":           true,
}

// logBusinessEventTypeDraftPick is the LogBusinessEvents EventType carrying
// draft pick data; it is the only business event draft repair consumes.
const logBusinessEventTypeDraftPick = 24

// shouldPersistRawEvent reports whether a raw event is worth storing: only
// outgoing draft/deck methods are ever read back, and of LogBusinessEvents
// only the draft pick events.
func shouldPersistRawEvent(kind, method string, payload []byte) bool {
	if kind != "outgoing" || !rawEventPersistMethods[method] {
		return false
	}
	if method != "LogBusinessEvents" {
		return true
	}
	var probe struct {
		EventType int64 `json:"EventType"`
	}
	if err := json.Unmarshal(payload, &probe); err != nil {
		return false
	}
	return probe.EventType == logBusinessEventTypeDraftPick
}

// InsertRawEvent stores a raw log event when a later repair pass can use it
// (see shouldPersistRawEvent). Returns whether a row was written.
func (s *Store) InsertRawEvent(ctx context.Context, tx *sql.Tx, logPath string, lineNo, byteOffset int64, kind, method, requestID string, payload []byte, rawText string) (bool, error) {
	if !shouldPersistRawEvent(kind, method, payload) {
		return false, nil
	}
	payloadText := ""
	if len(payload) > 0 {
		payloadText = string(payload)
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO events_raw (
			log_path, line_no, byte_offset, kind, method_name, request_id, payload_json, raw_text, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, logPath, lineNo, byteOffset, kind, method, requestID, payloadText, rawText, nowUTC())
	if err != nil {
		return false, fmt.Errorf("insert events_raw: %w", err)
	}
	return true, nil
}

// PruneRawEvents deletes stored raw events that no reader consumes — rows
// written before InsertRawEvent started filtering. Returns rows deleted.
func (s *Store) PruneRawEvents(ctx context.Context) (int64, error) {
	res, err := s.db.ExecContext(ctx, `
		DELETE FROM events_raw
		WHERE NOT (
			kind = 'outgoing'
			AND method_name IN ('LogBusinessEvents', 'EventPlayerDraftMakePick', 'DraftCompleteDraft', 'EventSetDeckV2', 'EventSetDeckV3')
			AND (
				method_name != 'LogBusinessEvents'
				OR (json_valid(payload_json) AND json_extract(payload_json, '$.EventType') = ?)
			)
		)
	`, logBusinessEventTypeDraftPick)
	if err != nil {
		return 0, fmt.Errorf("prune events_raw: %w", err)
	}
	deleted, err := res.RowsAffected()
	if err != nil {
		return 0, nil
	}
	return deleted, nil
}

func nullableInt(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func nullableIntPtr(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func nullInt64Ptr(v sql.NullInt64) *int64 {
	if !v.Valid {
		return nil
	}
	out := v.Int64
	return &out
}

func nullIfEmpty(v string) any {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil
	}
	return v
}

func nullableInt64Ptr(value int64) *int64 {
	out := value
	return &out
}

func parseStoredTime(raw string) (time.Time, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, false
	}
	return parsed, true
}

func boolToInt(v bool) int64 {
	if v {
		return 1
	}
	return 0
}
