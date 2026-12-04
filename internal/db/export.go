package db

import (
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// Export datasets and formats. Each dataset is one flat table, so the same
// rows serve both formats.
const (
	ExportMatches = "matches"
	ExportDrafts  = "drafts"
	ExportEconomy = "economy"

	ExportCSV  = "csv"
	ExportJSON = "json"
)

// ErrUnknownExport means an export named a dataset or format that doesn't exist.
var ErrUnknownExport = errors.New("unknown export")

// cardNamesSQL lists the names of the card ids in a JSON array column, falling
// back to the id for cards the catalog can't name.
func cardNamesSQL(column string) string {
	return fmt.Sprintf(`(
		SELECT group_concat(COALESCE(cc.name, CAST(j.value AS TEXT)), '; ')
		FROM json_each(CASE WHEN json_valid(%[1]s) THEN %[1]s ELSE '[]' END) j
		LEFT JOIN card_catalog cc ON cc.arena_id = j.value
	)`, column)
}

var exportQueries = map[string]string{
	// One row per match, newest last, with the columns the Matches page shows.
	ExportMatches: fmt.Sprintf(`
		SELECT
			m.id AS match_id,
			m.arena_match_id,
			m.started_at,
			m.ended_at,
			m.event_name,
			%[1]s AS best_of,
			COALESCE(m.result, 'unknown') AS result,
			m.win_reason,
			(SELECT COUNT(*) FROM games g WHERE g.match_id = m.id AND g.result = 'win') AS games_won,
			(SELECT COUNT(*) FROM games g WHERE g.match_id = m.id AND g.result = 'loss') AS games_lost,
			%[2]s AS game1_play_draw,
			m.opponent_name,
			(SELECT archetype FROM match_opponent_archetype_overrides o WHERE o.match_id = m.id) AS opponent_archetype,
			(
				SELECT d.name FROM match_decks md JOIN decks d ON d.id = md.deck_id
				WHERE md.match_id = m.id ORDER BY md.id LIMIT 1
			) AS deck_name,
			(
				SELECT d.format FROM match_decks md JOIN decks d ON d.id = md.deck_id
				WHERE md.match_id = m.id ORDER BY md.id LIMIT 1
			) AS deck_format,
			%[3]s AS turns,
			COALESCE(
				m.seconds_count,
				CASE WHEN m.started_at IS NOT NULL AND m.ended_at IS NOT NULL THEN
					CAST(ROUND((julianday(m.ended_at) - julianday(m.started_at)) * 86400.0) AS INTEGER)
				END
			) AS duration_seconds,
			(SELECT group_concat(tag, '; ') FROM (SELECT tag FROM match_tags t WHERE t.match_id = m.id ORDER BY tag)) AS tags,
			EXISTS (SELECT 1 FROM match_bookmarks b WHERE b.match_id = m.id) AS saved,
			m.persona_id AS arena_account
		FROM matches m
		ORDER BY COALESCE(m.started_at, m.ended_at, m.updated_at), m.id
	`, matchBestOfSQL, matchPlayDrawSQL, matchFullTurnCountSQL),

	// One row per pick, in draft order.
	ExportDrafts: `
		SELECT
			ds.id AS draft_id,
			ds.event_name,
			ds.is_bot_draft AS bot_draft,
			ds.started_at,
			ds.completed_at,
			dp.pack_number,
			dp.pick_number,
			dp.pick_ts AS picked_at,
			` + cardNamesSQL("dp.picked_card_ids") + ` AS picked_cards,
			dp.picked_card_ids,
			` + cardNamesSQL("dp.pack_card_ids") + ` AS pack_cards,
			dp.pack_card_ids,
			ds.persona_id AS arena_account
		FROM draft_picks dp
		JOIN draft_sessions ds ON ds.id = dp.draft_session_id
		ORDER BY COALESCE(ds.started_at, ds.created_at), ds.id, dp.pack_number, dp.pick_number
	`,

	// One row per inventory change, with the balances after it.
	ExportEconomy: `
		SELECT
			t.observed_at,
			t.source,
			t.source_id,
			t.event_name,
			t.event_link,
			t.gold_delta,
			t.gems_delta,
			t.wildcard_common_delta,
			t.wildcard_uncommon_delta,
			t.wildcard_rare_delta,
			t.wildcard_mythic_delta,
			t.cards_granted,
			t.vault_progress_delta,
			t.boosters_delta_json,
			t.custom_tokens_delta_json,
			t.vouchers_delta_json,
			s.gold AS gold_after,
			s.gems AS gems_after,
			s.persona_id AS arena_account
		FROM economy_transactions t
		JOIN economy_snapshots s ON s.id = t.snapshot_id
		ORDER BY COALESCE(t.observed_at, s.observed_at), t.snapshot_id, t.change_index
	`,
}

// ValidExport reports whether dataset and format name an export.
func ValidExport(dataset, format string) bool {
	_, ok := exportQueries[dataset]
	return ok && (format == ExportCSV || format == ExportJSON)
}

// Export writes one dataset to w as CSV (with a header row) or as a JSON
// array of objects, and returns how many rows it wrote. JSON-valued columns
// are embedded as JSON rather than as strings.
func (s *Store) Export(ctx context.Context, dataset, format string, w io.Writer) (int, error) {
	if !ValidExport(dataset, format) {
		return 0, fmt.Errorf("%w: %s as %s", ErrUnknownExport, dataset, format)
	}
	rows, err := s.db.QueryContext(ctx, exportQueries[dataset])
	if err != nil {
		return 0, fmt.Errorf("export %s: %w", dataset, err)
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return 0, err
	}

	buffered := bufio.NewWriter(w)
	var writeRow func([]any) error
	var finish func() error
	switch format {
	case ExportCSV:
		out := csv.NewWriter(buffered)
		if err := out.Write(columns); err != nil {
			return 0, err
		}
		record := make([]string, len(columns))
		writeRow = func(values []any) error {
			for i, value := range values {
				record[i] = csvCell(value)
			}
			return out.Write(record)
		}
		finish = func() error {
			out.Flush()
			return out.Error()
		}
	default:
		keys := make([][]byte, len(columns))
		for i, column := range columns {
			keys[i], _ = json.Marshal(column)
		}
		first := true
		if _, err := buffered.WriteString("["); err != nil {
			return 0, err
		}
		writeRow = func(values []any) error {
			var line bytes.Buffer
			if !first {
				line.WriteString(",")
			}
			first = false
			line.WriteString("\n  {")
			for i, value := range values {
				if i > 0 {
					line.WriteString(", ")
				}
				line.Write(keys[i])
				line.WriteString(": ")
				encoded, err := jsonCell(columns[i], value)
				if err != nil {
					return err
				}
				line.Write(encoded)
			}
			line.WriteString("}")
			_, err := buffered.Write(line.Bytes())
			return err
		}
		finish = func() error {
			if first {
				_, err := buffered.WriteString("]\n")
				return err
			}
			_, err := buffered.WriteString("\n]\n")
			return err
		}
	}

	values := make([]any, len(columns))
	pointers := make([]any, len(columns))
	for i := range values {
		pointers[i] = &values[i]
	}
	count := 0
	for rows.Next() {
		if err := rows.Scan(pointers...); err != nil {
			return count, fmt.Errorf("scan %s export row: %w", dataset, err)
		}
		if err := writeRow(values); err != nil {
			return count, err
		}
		count++
	}
	if err := rows.Err(); err != nil {
		return count, fmt.Errorf("read %s export: %w", dataset, err)
	}
	if err := finish(); err != nil {
		return count, err
	}
	return count, buffered.Flush()
}

func cellText(value any) string {
	switch v := value.(type) {
	case nil:
		return ""
	case []byte:
		return string(v)
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		if v {
			return "1"
		}
		return "0"
	default:
		return fmt.Sprint(v)
	}
}

// csvCell renders a value for a spreadsheet. Text that a spreadsheet would run
// as a formula (an opponent named "=HYPERLINK(...)") gets a leading
// apostrophe, which spreadsheets hide.
func csvCell(value any) string {
	text := cellText(value)
	switch value.(type) {
	case string, []byte:
		if text != "" && strings.ContainsRune("=+-@\t\r", rune(text[0])) {
			return "'" + text
		}
	}
	return text
}

func jsonCell(column string, value any) ([]byte, error) {
	switch v := value.(type) {
	case nil:
		return []byte("null"), nil
	case []byte:
		value = string(v)
	}
	if text, ok := value.(string); ok && (strings.HasSuffix(column, "_json") || strings.HasSuffix(column, "_ids")) && json.Valid([]byte(text)) {
		return []byte(text), nil
	}
	return json.Marshal(value)
}
