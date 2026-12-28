package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/db"
)

func newCanceledRequestServer(t *testing.T) *Server {
	t.Helper()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(context.Background(), database); err != nil {
		t.Fatal(err)
	}
	return NewServer(db.NewStore(database), "", nil)
}

func TestCanceledRequestsAreNotLogged(t *testing.T) {
	logged := captureLog(t)
	handler := newCanceledRequestServer(t).Handler()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	for _, path := range []string{"/api/live", "/api/live/draft", "/api/card-stats?event=PremierDraft_FRA_20260929"} {
		handler.ServeHTTP(httptest.NewRecorder(), localRequest(http.MethodGet, path, nil).WithContext(ctx))
	}
	if got := logged.String(); got != "" {
		t.Fatalf("log = %q, want nothing", got)
	}
}

func TestTimeoutsAndFailuresAreStillLogged(t *testing.T) {
	logged := captureLog(t)
	writeInternalError(httptest.NewRecorder(), "load the live draft", context.DeadlineExceeded)
	writeBadGateway(httptest.NewRecorder(), "17Lands is unavailable", errors.New("status 503"))
	want := "http 500: load the live draft: context deadline exceeded\nhttp 502: 17Lands is unavailable: status 503\n"
	if got := logged.String(); got != want {
		t.Fatalf("log = %q, want %q", got, want)
	}
}

// A page that goes away mid-download must not start the retry wait: the next
// request asks the outside service again.
func TestCanceledDownloadDoesNotDelayNextRequest(t *testing.T) {
	const cardID = 101
	for _, tc := range []struct{ name, host, path string }{
		{"17Lands ratings", "17lands.com", "/api/card-stats?event=PremierDraft_FRA_20260929"},
		{"Scryfall printings", "scryfall.com", "/api/cards/101/printings"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logged := captureLog(t)
			server := newCanceledRequestServer(t)
			if err := server.store.UpsertCardNames(context.Background(), map[int64]string{cardID: "Opt"}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			requests := 0
			failure := func(req *http.Request) error {
				cancel() // The page goes away mid-request.
				return req.Context().Err()
			}
			server.httpClient = &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
				if !strings.HasSuffix(req.URL.Host, tc.host) {
					t.Errorf("unexpected request to %s", req.URL)
				}
				requests++
				return nil, failure(req)
			})}
			handler := server.Handler()
			get := func(ctx context.Context) {
				handler.ServeHTTP(httptest.NewRecorder(), localRequest(http.MethodGet, tc.path, nil).WithContext(ctx))
			}

			get(ctx)
			if requests == 0 {
				t.Fatal("no download started")
			}
			if got := logged.String(); got != "" {
				t.Fatalf("canceled download logged %q", got)
			}

			// A real failure is asked for, logged, and does start the wait.
			failure = func(*http.Request) error { return errors.New("connection refused") }
			before := requests
			get(context.Background())
			if requests == before {
				t.Fatal("canceled download delayed the next request")
			}
			if !strings.Contains(logged.String(), "connection refused") {
				t.Fatalf("real failure not logged: %q", logged.String())
			}
			before = requests
			get(context.Background())
			if requests != before {
				t.Fatal("real failure did not start the retry wait")
			}
		})
	}
}
