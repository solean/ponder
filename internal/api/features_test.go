package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFeaturesReportsAI(t *testing.T) {
	for _, enabled := range []bool{true, false} {
		server := NewServer(nil, "", nil)
		server.aiEnabled = enabled

		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/features", nil))

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
		}
		var got featuresResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if got.AI != enabled {
			t.Fatalf("ai = %v, want %v", got.AI, enabled)
		}
	}
}

func TestAIRoutesNotFoundWithoutAI(t *testing.T) {
	server := NewServer(nil, "", nil)
	server.aiEnabled = false

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/ai/status"},
		{http.MethodGet, "/api/matches/1/review?game=1"},
		{http.MethodPost, "/api/matches/1/review?game=1"},
		{http.MethodGet, "/api/decks/1/primer"},
		{http.MethodPost, "/api/decks/1/primer"},
	} {
		rec := httptest.NewRecorder()
		server.Handler().ServeHTTP(rec, localRequest(tc.method, tc.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("%s %s status = %d, want 404: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}
