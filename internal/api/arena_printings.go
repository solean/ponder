package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/solean/ponder/internal/db"
)

// printingKey is a set code and collector number, lowercase as on Scryfall.
type printingKey struct {
	set    string
	number string
}

type arenaPrinting struct {
	arenaID int64
	name    string // NormalizeCardPreviewName of the title
}

// arenaPrintings finds Arena IDs by printing. Scryfall has no Arena ID for
// some printings Arena offers (Secret Lair and older basic lands, for one), but
// Arena's own card database says which set and collector number each ID is.
type arenaPrintings map[printingKey][]arenaPrinting

// scryfallSetCodes maps Arena's set codes to Scryfall's where they differ.
var scryfallSetCodes = map[string]string{
	"dar": "dom",
}

// arenaIDs returns the Arena IDs of a Scryfall card's printing. The name must
// match too, since Arena reuses some set codes with its own numbering.
func (p arenaPrintings) arenaIDs(card scryfallPreviewCard) []int64 {
	key := printingKey{set: strings.ToLower(card.Set), number: strings.ToLower(card.CollectorNumber)}
	name := db.NormalizeCardPreviewName(card.Name)
	var ids []int64
	for _, printing := range p[key] {
		if printing.name == name {
			ids = append(ids, printing.arenaID)
		}
	}
	return ids
}

// readArenaPrintings reads the printings of cardIDs, or of every card when
// cardIDs is nil, from the card database Arena installs. It returns none when
// Arena isn't installed. Tokens are left out: their numbers belong to a
// separate token set on Scryfall.
func readArenaPrintings(ctx context.Context, cardIDs []int64) (arenaPrintings, error) {
	path := discoverMTGARawCardDBPath()
	if path == "" {
		return nil, nil
	}
	rawDB, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open MTGA raw card db %q: %w", path, err)
	}
	defer rawDB.Close()

	query := `
		SELECT DISTINCT c.GrpId, LOWER(TRIM(c.ExpansionCode)), LOWER(TRIM(c.CollectorNumber)), l.Loc
		FROM Cards c
		JOIN Localizations_enUS l ON l.LocId = c.TitleId
		WHERE c.IsToken = 0
		  AND TRIM(COALESCE(c.ExpansionCode, '')) <> ''
		  AND TRIM(c.CollectorNumber) NOT IN ('', '0')
		  AND TRIM(COALESCE(l.Loc, '')) <> ''`
	var args []any
	if cardIDs != nil {
		encoded, err := json.Marshal(cardIDs)
		if err != nil {
			return nil, fmt.Errorf("encode card ids: %w", err)
		}
		query += ` AND c.GrpId IN (SELECT value FROM json_each(?))`
		args = append(args, string(encoded))
	}
	rows, err := rawDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query MTGA raw card printings: %w", err)
	}
	defer rows.Close()

	printings := make(arenaPrintings)
	for rows.Next() {
		var id int64
		var key printingKey
		var name string
		if err := rows.Scan(&id, &key.set, &key.number, &name); err != nil {
			return nil, fmt.Errorf("scan MTGA raw card printing: %w", err)
		}
		if code, ok := scryfallSetCodes[key.set]; ok {
			key.set = code
		}
		printings[key] = append(printings[key], arenaPrinting{arenaID: id, name: db.NormalizeCardPreviewName(name)})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate MTGA raw card printings: %w", err)
	}
	return printings, nil
}
