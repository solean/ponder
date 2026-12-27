package api

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/db"
)

type arenaTestCard struct {
	id      int64
	name    string
	set     string
	number  string
	isToken bool
}

// useArenaCards points the card database lookup at one holding cards. Call it
// after newCardPreviewTestServer, which clears the path.
func useArenaCards(t *testing.T, cards ...arenaTestCard) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "Raw_CardDatabase_test.mtga")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := raw.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TABLE Cards (GrpId INTEGER PRIMARY KEY, TitleId INT, ExpansionCode TEXT, CollectorNumber TEXT, IsToken BOOLEAN)`)
	exec(`CREATE TABLE Localizations_enUS (LocId INT NOT NULL, Formatted INT NOT NULL, Loc TEXT, PRIMARY KEY (LocId, Formatted))`)
	for _, c := range cards {
		exec(`INSERT INTO Cards VALUES (?, ?, ?, ?, ?)`, c.id, c.id, c.set, c.number, c.isToken)
		exec(`INSERT INTO Localizations_enUS VALUES (?, 0, ?), (?, 1, ?)`, c.id, c.name, c.id, "<nobr>"+c.name+"</nobr>")
	}
	t.Setenv(mtgaRawCardDBEnvVar, path)
}

func printingJSON(arenaID int64, name, set, number string) string {
	return fmt.Sprintf(`{"arena_id":%d,"name":%q,"set":%q,"collector_number":%q,"image_uris":{"normal":"https://img/%s-%s.jpg"}}`,
		arenaID, name, set, number, set, number)
}

// Scryfall doesn't know these Arena IDs. A newer Island is stored under the
// same name, which used to be what they showed.
func TestCardPreviewUsesArenaPrintingBeforeName(t *testing.T) {
	ctx := context.Background()
	server, store, requests := newCardPreviewTestServer(t, func(req *http.Request) (int, string, error) {
		if req.Method == http.MethodGet {
			return http.StatusNotFound, `{"object":"error"}`, nil
		}
		body, _ := io.ReadAll(req.Body)
		for _, want := range []string{
			`{"set":"usg","collector_number":"336"}`,
			`{"set":"dom","collector_number":"254"}`,
			`{"set":"unk","collector_number":"7"}`,
		} {
			if !strings.Contains(string(body), want) {
				t.Errorf("collection body = %s, want %s", body, want)
			}
		}
		return http.StatusOK, `{"data":[` + strings.Join([]string{
			printingJSON(0, "Island", "usg", "336"),
			printingJSON(0, "Island", "dom", "254"),
			// Same set and number, different card: Arena's numbering differs.
			printingJSON(0, "Goblin Token Maker", "unk", "7"),
		}, ",") + `]}`, nil
	})
	useArenaCards(t,
		arenaTestCard{id: 12053, name: "Island", set: "USG", number: "336"},
		arenaTestCard{id: 67011, name: "Island", set: "DAR", number: "254"},
		arenaTestCard{id: 500, name: "Island", set: "UNK", number: "7"},
	)
	if err := store.UpsertCardPreviews(ctx, []db.CardPreview{
		{ArenaID: 107217, Name: "Island", ImageURL: "https://img/spm-190.jpg"},
	}); err != nil {
		t.Fatal(err)
	}

	ask := []cardPreviewRequest{{CardID: 12053, Name: "Island"}, {CardID: 67011, Name: "Island"}, {CardID: 500, Name: "Island"}}
	want := []string{"https://img/usg-336.jpg", "https://img/dom-254.jpg", "https://img/spm-190.jpg"}
	check := func() {
		t.Helper()
		for i, got := range server.resolveCardPreviews(ctx, ask) {
			if got == nil || got.ImageURL != want[i] {
				t.Errorf("preview for %d = %+v, want %s", ask[i].CardID, got, want[i])
			}
		}
	}
	check()
	// The answers are stored.
	before := len(*requests)
	check()
	if len(*requests) != before {
		t.Fatal("stored printings asked Scryfall again")
	}
}

func TestSyncFindsCardsByArenaPrinting(t *testing.T) {
	ctx := context.Background()
	file := strings.Join([]string{
		printingJSON(0, "Island", "usg", "336"),
		// Arena files 75023 under Unstable, but Scryfall knows the ID itself.
		printingJSON(0, "Swamp", "ust", "214"),
		printingJSON(75023, "Swamp", "pana", "243"),
		printingJSON(107217, "Island", "spm", "190"),
		printingJSON(0, "Spirited Companion", "vow", "2"),
	}, "\n")
	server, store, _ := newCardPreviewTestServer(t, func(req *http.Request) (int, string, error) {
		if req.URL.Host == "data.scryfall.io" {
			return http.StatusOK, file, nil
		}
		return http.StatusOK, `{"jsonl_download_uri":"https://data.scryfall.io/cards.jsonl"}`, nil
	})
	useArenaCards(t,
		arenaTestCard{id: 12053, name: "Island", set: "USG", number: "336"},
		arenaTestCard{id: 75023, name: "Swamp", set: "UST", number: "214"},
		arenaTestCard{id: 79098, name: "Spirited Companion", set: "VOW", number: "2", isToken: true},
	)
	// What the name lookup stored before.
	if err := store.UpsertCardPreviews(ctx, []db.CardPreview{
		{ArenaID: 12053, Name: "Island", ImageURL: "https://img/spm-190.jpg"},
	}); err != nil {
		t.Fatal(err)
	}

	if err := server.syncAllCardPreviews(ctx); err != nil {
		t.Fatal(err)
	}
	stored, err := store.LookupCardPreviews(ctx, []int64{12053, 75023, 79098, 107217})
	if err != nil {
		t.Fatal(err)
	}
	for id, want := range map[int64]string{
		12053:  "https://img/usg-336.jpg",
		75023:  "https://img/pana-243.jpg",
		107217: "https://img/spm-190.jpg",
	} {
		if got := stored[id].ImageURL; got != want {
			t.Errorf("image for %d = %q, want %q", id, got, want)
		}
	}
	if p, ok := stored[79098]; ok {
		t.Errorf("token matched a card in the main set: %+v", p)
	}
}
