package db

import (
	"context"
	"regexp"
	"strings"
)

// validPersonaID matches Arena persona IDs (uppercase base32 today). The scope
// is written into SQL as a literal, so anything else never reaches a query.
var validPersonaID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

type arenaAccountKey struct{}

// WithArenaAccount limits the records read with ctx to one Arena
// account. An empty personaID, or one that is not a valid persona ID, leaves
// ctx reading every account.
func WithArenaAccount(ctx context.Context, personaID string) context.Context {
	personaID = strings.TrimSpace(personaID)
	if !validPersonaID.MatchString(personaID) {
		return ctx
	}
	return context.WithValue(ctx, arenaAccountKey{}, personaID)
}

// ArenaAccountFromContext returns the account ctx is limited to, or "" when it
// reads every account.
func ArenaAccountFromContext(ctx context.Context) string {
	personaID, _ := ctx.Value(arenaAccountKey{}).(string)
	return personaID
}

// accountScope returns a SQL predicate that keeps rows whose persona column
// belongs to ctx's account, or a predicate that is always true when ctx reads
// every account. Untagged rows belong to no account and are hidden while one
// is selected.
func accountScope(ctx context.Context, column string) string {
	personaID := ArenaAccountFromContext(ctx)
	if personaID == "" {
		return "1"
	}
	return column + " = '" + personaID + "'"
}

type ingestAccountKey struct{}

// WithIngestAccount names the Arena account whose log is being written with
// ctx, so lookups that match an existing row by event name and time skip rows
// known to belong to another account. An empty or invalid personaID leaves ctx
// unchanged. It is separate from WithArenaAccount, which filters reads and
// hides untagged rows.
func WithIngestAccount(ctx context.Context, personaID string) context.Context {
	personaID = strings.TrimSpace(personaID)
	if !validPersonaID.MatchString(personaID) {
		return ctx
	}
	return context.WithValue(ctx, ingestAccountKey{}, personaID)
}

// ingestScope returns a SQL predicate that drops rows tagged with an account
// other than the one ctx is writing for. Untagged rows still match: they are
// either ambiguous legacy data or rows the open batch has yet to claim.
func ingestScope(ctx context.Context, column string) string {
	personaID, _ := ctx.Value(ingestAccountKey{}).(string)
	if personaID == "" {
		return "1"
	}
	return "(" + column + " IS NULL OR " + column + " = '" + personaID + "')"
}

// accountScopeVia keeps rows whose column references a row of parent (a
// table with an id and a persona_id) from ctx's account. It is always true
// when ctx reads every account, so rows without a parent stay visible then.
func accountScopeVia(ctx context.Context, column, parent string) string {
	personaID := ArenaAccountFromContext(ctx)
	if personaID == "" {
		return "1"
	}
	return column + " IN (SELECT id FROM " + parent + " WHERE persona_id = '" + personaID + "')"
}

// IsValidPersonaID reports whether s looks like an Arena persona ID.
func IsValidPersonaID(s string) bool {
	return validPersonaID.MatchString(s)
}

// CheckMatchScope and CheckDeckScope guard ID-based routes before they load
// child rows, derive analytics or write edits. With no filter the handlers
// retain their usual missing-record behavior.
func (s *Store) CheckMatchScope(ctx context.Context, id int64) error {
	return s.checkAccountScope(ctx, "matches", id)
}

func (s *Store) CheckDeckScope(ctx context.Context, id int64) error {
	return s.checkAccountScope(ctx, "decks", id)
}

func (s *Store) checkAccountScope(ctx context.Context, table string, id int64) error {
	persona := ArenaAccountFromContext(ctx)
	if persona == "" {
		return nil
	}
	var found int
	return s.db.QueryRowContext(ctx, "SELECT 1 FROM "+table+" WHERE id = ? AND persona_id = ?", id, persona).Scan(&found)
}
