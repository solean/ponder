package db

import (
	"context"
	"database/sql"
	"testing"
)

const scopeTestEvent = "QuickDraft_FIN_20250619"

// inIngestTx runs fn the way the parser does: with the account on ctx, and
// rows claimed for it only at commit.
func inIngestTx(t *testing.T, store *Store, personaID string, fn func(ctx context.Context, tx *sql.Tx) error) {
	t.Helper()
	ctx := context.Background()
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	marks, err := store.PersonaWatermarks(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	if err := fn(WithIngestAccount(ctx, personaID), tx); err != nil {
		t.Fatal(err)
	}
	if err := store.ClaimPersonaRows(ctx, tx, personaID, marks); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func scanString(t *testing.T, db *sql.DB, query string, args ...any) string {
	t.Helper()
	var out sql.NullString
	if err := db.QueryRow(query, args...).Scan(&out); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return out.String
}

const accountRecordsSQL = `
	SELECT group_concat(run, ' ') FROM (
		SELECT COALESCE(persona_id, 'none') || ':' || wins || '-' || losses AS run
		FROM event_runs ORDER BY persona_id, id
	)`

func TestMatchRecordsStayWithTheirAccount(t *testing.T) {
	t.Parallel()
	database, store := openEconomyTestDB(t)
	play := func(personaID, matchID, startedAt string, winner int64) {
		inIngestTx(t, store, personaID, func(ctx context.Context, tx *sql.Tx) error {
			if _, err := store.UpsertMatchStart(ctx, tx, matchID, scopeTestEvent, 1, startedAt); err != nil {
				return err
			}
			_, _, _, err := store.UpdateMatchEnd(ctx, tx, matchID, 1, winner, 5, 300, "Game", startedAt)
			return err
		})
	}
	play("ACCOUNT_A", "a1", "2026-07-01T18:00:00Z", 1)
	play("ACCOUNT_B", "b1", "2026-07-01T18:30:00Z", 2)
	play("ACCOUNT_A", "a2", "2026-07-01T19:00:00Z", 1)

	if got, want := scanString(t, database, accountRecordsSQL), "ACCOUNT_A:2-0 ACCOUNT_B:0-1"; got != want {
		t.Fatalf("run records = %q, want %q", got, want)
	}
}

func TestUntaggedRowsStillMatchDuringIngest(t *testing.T) {
	t.Parallel()
	database, store := openEconomyTestDB(t)
	if _, err := database.Exec(`
		INSERT INTO event_runs (event_name, started_at, updated_at) VALUES (?1, '2026-07-01T18:00:00Z', 'now');
		INSERT INTO draft_sessions (event_name, is_bot_draft, started_at, created_at, updated_at)
		VALUES (?1, 1, '2026-07-01T18:00:00Z', 'now', 'now');
	`, scopeTestEvent); err != nil {
		t.Fatal(err)
	}
	inIngestTx(t, store, "ACCOUNT_A", func(ctx context.Context, tx *sql.Tx) error {
		if _, err := store.EnsureDraftSession(ctx, tx, scopeTestEvent, nil, true, "2026-07-01T18:01:00Z"); err != nil {
			return err
		}
		return store.BumpEventRunRecord(ctx, tx, scopeTestEvent, "win", "2026-07-01T18:30:00Z")
	})

	if got := scanString(t, database, `SELECT COUNT(*) FROM draft_sessions`); got != "1" {
		t.Fatalf("draft sessions = %s, want the untagged one reused", got)
	}
	if got, want := scanString(t, database, accountRecordsSQL), "none:1-0"; got != want {
		t.Fatalf("run records = %q, want %q", got, want)
	}
}

// B's payment lands nearer A's join than its own, so only the account tells
// whose run it paid for.
func TestPaymentsLinkWithinTheirAccount(t *testing.T) {
	t.Parallel()
	database, store := openEconomyTestDB(t)
	enter := func(personaID, joinedAt, paidAt, guid string, line int64) {
		inIngestTx(t, store, personaID, func(ctx context.Context, tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO event_runs (event_name, entry_currency_type, started_at, updated_at) VALUES (?, 'Gold', ?, 'now')
			`, scopeTestEvent, joinedAt); err != nil {
				return err
			}
			changes := `[{"Source":"EventPayEntry","SourceId":"` + guid + `","InventoryGold":-5000},{"Source":"EventGrantCardPool","SourceId":"` + scopeTestEvent + `"}]`
			id, _, err := store.InsertEconomySnapshot(ctx, tx, "Player.log", line, EconomySnapshotRecord{ObservedAt: paidAt, ChangesJSON: changes})
			if err != nil {
				return err
			}
			_, err = store.DeriveEconomyTransactions(ctx, tx, id, paidAt, changes)
			return err
		})
	}
	enter("ACCOUNT_A", "2026-07-01T18:00:00Z", "2026-07-01T18:06:00Z", "guid-a", 1)
	enter("ACCOUNT_B", "2026-07-01T18:10:00Z", "2026-07-01T18:01:00Z", "guid-b", 2)

	const linksSQL = `
		SELECT group_concat(link, ' ') FROM (
			SELECT er.persona_id || '<' || es.persona_id || ':' || et.source AS link
			FROM event_runs er
			JOIN economy_transactions et ON et.event_run_id = er.id
			JOIN economy_snapshots es ON es.id = et.snapshot_id
			ORDER BY er.persona_id, et.id
		)`
	const want = "ACCOUNT_A<ACCOUNT_A:EventPayEntry ACCOUNT_A<ACCOUNT_A:EventGrantCardPool " +
		"ACCOUNT_B<ACCOUNT_B:EventPayEntry ACCOUNT_B<ACCOUNT_B:EventGrantCardPool"
	if got := scanString(t, database, linksSQL); got != want {
		t.Fatalf("links = %q, want %q", got, want)
	}

	// Repair has no current account, so it must go by each snapshot's own.
	if _, err := database.Exec(`
		UPDATE economy_transactions SET event_run_id = NULL;
		UPDATE event_runs SET pay_source_id = NULL;
	`); err != nil {
		t.Fatal(err)
	}
	if err := store.RepairEventRunInstances(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := scanString(t, database, linksSQL); got != want {
		t.Fatalf("links after repair = %q, want %q", got, want)
	}
}

func TestCoursesMatchRunsWithinTheirAccount(t *testing.T) {
	t.Parallel()
	for name, drafted := range map[string]bool{"join": false, "draft": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			database, store := openEconomyTestDB(t)
			inIngestTx(t, store, "ACCOUNT_A", func(ctx context.Context, tx *sql.Tx) error {
				if drafted {
					_, err := store.EnsureDraftSession(ctx, tx, scopeTestEvent, nil, true, "2026-07-01T18:00:00Z")
					return err
				}
				return store.UpsertEventRunJoin(ctx, tx, scopeTestEvent, "Gold", 5000, "2026-07-01T18:00:00Z")
			})
			inIngestTx(t, store, "ACCOUNT_B", func(ctx context.Context, tx *sql.Tx) error {
				return store.UpsertEventCourse(ctx, tx, EventCourseRecord{CourseID: "guid-b", EventName: scopeTestEvent, Wins: 4}, "2026-07-01T18:05:00Z")
			})
			const want = "ACCOUNT_A:0-0 ACCOUNT_B:4-0"
			if got := scanString(t, database, accountRecordsSQL); got != want {
				t.Fatalf("run records = %q, want %q", got, want)
			}

			// A repair that recreates B's run keeps it off A's, and tags it.
			if _, err := database.Exec(`DELETE FROM event_runs WHERE persona_id = 'ACCOUNT_B'`); err != nil {
				t.Fatal(err)
			}
			if err := store.RepairEventRunInstances(context.Background()); err != nil {
				t.Fatal(err)
			}
			if got := scanString(t, database, accountRecordsSQL); got != want {
				t.Fatalf("run records after repair = %q, want %q", got, want)
			}
		})
	}
}

func TestRepairKeepsAccountsDraftRunsApart(t *testing.T) {
	t.Parallel()
	database, store := openEconomyTestDB(t)
	// A's join never got its draft session, B's session never got its run, and
	// B's deck is the only one with a record.
	if _, err := database.Exec(`
		INSERT INTO draft_sessions (id, event_name, is_bot_draft, started_at, persona_id, created_at, updated_at) VALUES
			(1, ?1, 1, '2026-07-01T18:05:00Z', 'ACCOUNT_B', 'now', 'now'),
			(2, ?1, 1, '2026-07-01T20:00:00Z', 'ACCOUNT_A', 'now', 'now');
		INSERT INTO event_runs (event_name, started_at, ended_at, persona_id, updated_at)
		VALUES (?1, '2026-07-01T18:06:00Z', '2026-07-01T19:00:00Z', 'ACCOUNT_A', 'now');
		INSERT INTO decks (id, arena_deck_id, event_name, format, last_updated, persona_id, created_at, updated_at)
		VALUES (1, 'deck-b', ?1, 'Draft', '2026-07-01T20:05:00Z', 'ACCOUNT_B', 'now', 'now');
		INSERT INTO matches (id, arena_match_id, event_name, result, started_at, ended_at, persona_id, created_at, updated_at)
		VALUES (1, 'b1', ?1, 'win', '2026-07-01T20:10:00Z', '2026-07-01T20:30:00Z', 'ACCOUNT_B', 'now', 'now');
		INSERT INTO match_decks (match_id, deck_id, snapshot_reason, created_at) VALUES (1, 1, 'test', 'now');
	`, scopeTestEvent); err != nil {
		t.Fatal(err)
	}
	if err := store.RepairEventRunInstances(context.Background()); err != nil {
		t.Fatal(err)
	}

	if got := scanString(t, database, `
		SELECT COUNT(*) FROM event_runs er JOIN draft_sessions ds ON ds.id = er.draft_session_id
		WHERE er.persona_id IS NOT ds.persona_id
	`); got != "0" {
		t.Fatalf("%s runs attached to another account's draft", got)
	}
	if got := scanString(t, database, `SELECT COUNT(*) FROM event_runs WHERE draft_session_id IS NULL AND persona_id = 'ACCOUNT_A'`); got != "1" {
		t.Fatalf("A's run without a draft was merged into B's")
	}
	if got := scanString(t, database, `SELECT wins FROM event_runs WHERE draft_session_id = 2`); got != "0" {
		t.Fatalf("A's draft run took %s wins from B's deck", got)
	}
}

func TestEventAliasPrefersTheIngestAccount(t *testing.T) {
	t.Parallel()
	_, store := openEconomyTestDB(t)
	join := func(personaID, event, ts string) {
		inIngestTx(t, store, personaID, func(ctx context.Context, tx *sql.Tx) error {
			return store.UpsertEventRunJoin(ctx, tx, event, "Gold", 5000, ts)
		})
	}
	join("ACCOUNT_A", "QuickDraft_FIN_20250619", "2026-07-01T18:00:00Z")
	join("ACCOUNT_B", "QuickDraft_FIN_20250701", "2026-07-02T18:00:00Z")

	// C has no run of its own, so it still learns the name from the others.
	for personaID, want := range map[string]string{
		"ACCOUNT_A": "QuickDraft_FIN_20250619",
		"ACCOUNT_C": "QuickDraft_FIN_20250701",
	} {
		inIngestTx(t, store, personaID, func(ctx context.Context, tx *sql.Tx) error {
			got, err := store.resolveEventNameAlias(ctx, tx, "FIN_Quick_Draft")
			if got != want {
				t.Errorf("%s alias = %q, want %q", personaID, got, want)
			}
			return err
		})
	}
}
