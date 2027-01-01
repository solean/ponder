package api

import (
	"context"
	"net/http"
	"reflect"
	"testing"
	"time"
)

func TestCardColorsFromScryfallAreStored(t *testing.T) {
	ctx := context.Background()
	server, _, requests := newCardPreviewTestServer(t, func(*http.Request) (int, string, error) {
		return http.StatusOK, `{"data": [` + boltJSON + `]}`, nil
	})

	// Scryfall knows 101 but not 999. Neither is asked about again.
	for range 2 {
		colors := server.resolveCardColorIdentities(ctx, []int64{101, 999})
		if want := map[int64][]string{101: {"R"}}; !reflect.DeepEqual(colors, want) {
			t.Fatalf("colors = %v, want %v", colors, want)
		}
	}
	if len(*requests) != 1 {
		t.Fatalf("asked Scryfall %d times, want 1", len(*requests))
	}

	// The stored answer outlives the process.
	restarted := NewServer(server.store, "", nil)
	restarted.httpClient = nil
	if colors := restarted.resolveCardColorIdentities(ctx, []int64{101}); !reflect.DeepEqual(colors[101], []string{"R"}) {
		t.Fatalf("colors after a restart = %v", colors)
	}
}

func TestCardColorsStopAskingWhileScryfallIsUnreachable(t *testing.T) {
	ctx := context.Background()
	server, _, requests := newCardPreviewTestServer(t, offline)
	cardIDs := make([]int64, 3*scryfallSearchBatchMax)
	for i := range cardIDs {
		cardIDs[i] = int64(i + 1)
	}

	for range 2 {
		if colors := server.resolveCardColorIdentities(ctx, cardIDs); len(colors) != 0 {
			t.Fatalf("colors = %v while offline", colors)
		}
	}
	if len(*requests) != 1 {
		t.Fatalf("asked Scryfall %d times, want 1", len(*requests))
	}

	server.cardColorsFailedAt = time.Now().Add(-cardColorFailureRetryInterval)
	server.resolveCardColorIdentities(ctx, cardIDs)
	if len(*requests) != 2 {
		t.Fatalf("asked Scryfall %d times once the wait was over, want 2", len(*requests))
	}
}

func TestCardColorsAskAgainAfterAClosedPage(t *testing.T) {
	server, _, _ := newCardPreviewTestServer(t, func(req *http.Request) (int, string, error) {
		if err := req.Context().Err(); err != nil {
			return 0, "", err
		}
		return http.StatusOK, `{"data": [` + boltJSON + `]}`, nil
	})
	closed, cancel := context.WithCancel(context.Background())
	cancel()
	if colors := server.fetchUnstoredCardColors(closed, []int64{101}); len(colors) != 0 {
		t.Fatalf("colors = %v from a canceled request", colors)
	}
	if colors := server.resolveCardColorIdentities(context.Background(), []int64{101}); len(colors) != 1 {
		t.Fatal("a closed page kept the next one from asking Scryfall")
	}
}

func TestMatchColorsForCardQuantitiesIgnoresTinySplash(t *testing.T) {
	t.Parallel()

	colors, known := matchColorsForCardQuantities(
		map[int64]int64{
			1: 18,
			2: 14,
			3: 2,
		},
		map[int64][]string{
			1: {"U"},
			2: {"B"},
			3: {"R"},
		},
	)

	if !known {
		t.Fatal("expected colors to be known")
	}
	if want := []string{"U", "B"}; !reflect.DeepEqual(colors, want) {
		t.Fatalf("colors = %v, want %v", colors, want)
	}
}

func TestMatchColorsForCardQuantitiesFallsBackForSmallSamples(t *testing.T) {
	t.Parallel()

	colors, known := matchColorsForCardQuantities(
		map[int64]int64{
			1: 2,
		},
		map[int64][]string{
			1: {"R"},
		},
	)

	if !known {
		t.Fatal("expected colors to be known")
	}
	if want := []string{"R"}; !reflect.DeepEqual(colors, want) {
		t.Fatalf("colors = %v, want %v", colors, want)
	}
}

func TestMatchColorsForCardQuantitiesKeepsColorlessDecks(t *testing.T) {
	t.Parallel()

	colors, known := matchColorsForCardQuantities(
		map[int64]int64{
			1: 20,
		},
		map[int64][]string{
			1: {},
		},
	)

	if !known {
		t.Fatal("expected colors to be known")
	}
	if len(colors) != 0 {
		t.Fatalf("colors = %v, want colorless deck", colors)
	}
}
