package api

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/solean/ponder/internal/db"
)

// cardFacesRecheckInterval is how often a poll may look for a newer Arena card
// database. Arena replaces the file when it updates.
const cardFacesRecheckInterval = time.Minute

// arenaCardFaces keeps the alternate-face links from Arena's card database in
// memory. The file ships with the game, so this works offline.
type arenaCardFaces struct {
	mu        sync.Mutex
	checkedAt time.Time
	path      string
	modTime   time.Time
	faces     db.CardFaces
}

func (a *arenaCardFaces) load(ctx context.Context) db.CardFaces {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.checkedAt.IsZero() && time.Since(a.checkedAt) < cardFacesRecheckInterval {
		return a.faces
	}
	a.checkedAt = time.Now()

	path := discoverMTGARawCardDBPath()
	if path == "" {
		return a.faces
	}
	info, err := os.Stat(path)
	if err != nil || (path == a.path && info.ModTime().Equal(a.modTime)) {
		return a.faces
	}
	// The result outlives this request, so its cancellation must not cost the
	// next minute of polls their mapping.
	faces, err := readArenaCardFaces(context.WithoutCancel(ctx), path)
	if err != nil {
		log.Printf("arena card face lookup failed: %v", err)
		return a.faces
	}
	a.path, a.modTime, a.faces = path, info.ModTime(), faces
	return a.faces
}

// readArenaCardFaces reads every alternate face. LinkedFaceType says which side
// of a pair a row is; the listed values are the faces that never appear in a
// decklist, and each links to exactly one card that does:
//
//	1 back of a transforming card     13 prototype
//	5 half of a split card            15 half of a room
//	7 adventure                       17 omen
//	9 back of a modal card            11 specialized version
//
// Two kinds are left out: a melded card (3) stands for two physical cards, and
// a prepared creature's spell (20) is only ever cast as a copy.
func readArenaCardFaces(ctx context.Context, path string) (db.CardFaces, error) {
	rawDB, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open MTGA raw card db %q: %w", path, err)
	}
	defer rawDB.Close()

	rows, err := rawDB.QueryContext(ctx, `
		SELECT GrpId, LinkedFaceGrpIds
		FROM Cards
		WHERE LinkedFaceType IN (1, 5, 7, 9, 11, 13, 15, 17)
	`)
	if err != nil {
		return nil, fmt.Errorf("query MTGA raw card faces: %w", err)
	}
	defer rows.Close()

	faces := make(db.CardFaces)
	for rows.Next() {
		var faceID int64
		var linked string
		if err := rows.Scan(&faceID, &linked); err != nil {
			return nil, fmt.Errorf("scan MTGA raw card face: %w", err)
		}
		// Anything but a single id is a link this code doesn't understand.
		frontID, err := strconv.ParseInt(strings.TrimSpace(linked), 10, 64)
		if err != nil || faceID <= 0 || frontID <= 0 {
			continue
		}
		faces[faceID] = frontID
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate MTGA raw card faces: %w", err)
	}
	return faces, nil
}
