package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"path/filepath"
	"time"

	"github.com/solean/ponder/internal/model"
)

// Cube packs can use a different printing from the one rated by 17Lands.
// Resolve aliases locally, even for cached snapshots. If Arena's catalog is
// unavailable or incompatible the original exact-ID ratings still work.
func cubePrintingAliases(ctx context.Context, cards []model.CardStat) map[int64]int64 {
	path := discoverMTGARawCardDBPath()
	if path == "" || len(cards) == 0 {
		return nil
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil
	}
	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro"}
	raw, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil
	}
	defer raw.Close()
	ids := make([]int64, len(cards))
	for i, card := range cards {
		ids[i] = card.ArenaID
	}
	encoded, err := json.Marshal(ids)
	if err != nil {
		return nil
	}
	// Only infer single-face, non-rebalanced printings with the same rules.
	// A title alone can represent multiple cards. Never choose between two
	// eligible ratings, even when one has more games.
	ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	rows, err := raw.QueryContext(ctx, `
		WITH rated AS (SELECT value AS id FROM json_each(?))
		SELECT p.GrpId, MIN(r.GrpId)
		FROM Cards r JOIN Cards p ON p.TitleId = r.TitleId
		WHERE r.GrpId IN (SELECT id FROM rated) AND p.GrpId NOT IN (SELECT id FROM rated)
		  AND r.TitleId > 0 AND r.IsToken = 0 AND p.IsToken = 0
		  AND r.IsRebalanced = 0 AND p.IsRebalanced = 0
		  AND r.LinkedFaceType = 0 AND p.LinkedFaceType = 0
		  AND p.AbilityIds = r.AbilityIds AND p.HiddenAbilityIds = r.HiddenAbilityIds
		  AND p.OldSchoolManaText = r.OldSchoolManaText AND p.Colors = r.Colors
		  AND p.Types = r.Types AND p.Subtypes = r.Subtypes AND p.Supertypes = r.Supertypes
		  AND p.Power = r.Power AND p.Toughness = r.Toughness
		GROUP BY p.GrpId HAVING COUNT(*) = 1`, string(encoded))
	if err != nil {
		return nil
	}
	defer rows.Close()
	aliases := make(map[int64]int64)
	for rows.Next() {
		var printing, rated int64
		if err := rows.Scan(&printing, &rated); err != nil {
			return nil
		}
		aliases[printing] = rated
	}
	if rows.Err() != nil {
		return nil
	}
	return aliases
}
