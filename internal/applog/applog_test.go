package applog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}

func TestWriterAppendsToExistingFile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Logs", "Ponder")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte("earlier\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	w, err := Open(dir, 1024)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()
	if _, err := w.Write([]byte("later\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}

	if got := readFile(t, w.Path()); got != "earlier\nlater\n" {
		t.Fatalf("log = %q", got)
	}
}

func TestWriterCreatesMissingDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "a", "b")
	w, err := Open(dir, 0)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()
	if w.Path() != filepath.Join(dir, FileName) {
		t.Fatalf("Path = %q", w.Path())
	}
	if _, err := os.Stat(w.Path()); err != nil {
		t.Fatalf("log file not created: %v", err)
	}
}

func TestWriterRotatesAtCap(t *testing.T) {
	dir := t.TempDir()
	w, err := Open(dir, 10)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	for _, line := range []string{"first\n", "second\n", "third\n"} {
		if _, err := w.Write([]byte(line)); err != nil {
			t.Fatalf("Write %q: %v", line, err)
		}
	}

	// "first\n" + "second\n" is over 10 bytes, so each later line starts a
	// new file and only one backup is kept.
	if got := readFile(t, w.Path()); got != "third\n" {
		t.Fatalf("active log = %q", got)
	}
	if got := readFile(t, filepath.Join(dir, BackupName)); got != "second\n" {
		t.Fatalf("backup log = %q", got)
	}
}

func TestWriterRotatesOversizedExistingFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte(strings.Repeat("x", 20)), 0o644); err != nil {
		t.Fatal(err)
	}
	w, err := Open(dir, 10)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()
	if _, err := w.Write([]byte("new\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if got := readFile(t, w.Path()); got != "new\n" {
		t.Fatalf("active log = %q", got)
	}
	if got := readFile(t, filepath.Join(dir, BackupName)); got != strings.Repeat("x", 20) {
		t.Fatalf("backup log = %q", got)
	}
}

func TestWriterKeepsOversizedEntryInEmptyFile(t *testing.T) {
	dir := t.TempDir()
	w, err := Open(dir, 4)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()
	if _, err := w.Write([]byte("much too long\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if got := readFile(t, w.Path()); got != "much too long\n" {
		t.Fatalf("active log = %q", got)
	}
	if _, err := os.Stat(filepath.Join(dir, BackupName)); !os.IsNotExist(err) {
		t.Fatalf("unexpected backup: %v", err)
	}
}

func TestWriterFailsAfterClose(t *testing.T) {
	w, err := Open(t.TempDir(), 0)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := w.Write([]byte("x")); err == nil {
		t.Fatal("Write after Close succeeded")
	}
}

func TestRedact(t *testing.T) {
	for _, tc := range []struct{ name, home, in, want string }{
		{"home folder", "/Users/me", "using /Users/me/Library/ponder.db\n", "using ~/Library/ponder.db\n"},
		{"home folder outside /Users", "/Network/Homes/me", "open /Network/Homes/me/a.db: denied", "open ~/a.db: denied"},
		{"name that starts like the home folder", "/Users/ann", "open /Users/anna/a.db", "open ~/a.db"},
		{"another account, quoted", "/Users/me", `path="/Users/jane.doe-smith"`, `path="~"`},
		{"several paths", "", "rename /Users/me/a /Users/me/b: exists", "rename ~/a ~/b: exists"},
		{"shared folder", "/Users/me", "/Users/Shared/Epic Games/MTGA.app", "/Users/Shared/Epic Games/MTGA.app"},
		{"folder that starts like Shared", "", "/Users/sharedfiles/a", "~/a"},
		{"volume with a space", "/Users/me", "open /Volumes/Jane's Backup/ponder/a.db: denied", "open /Volumes/<volume>/ponder/a.db: denied"},
		{"volume root", "", "stat /Volumes/Jane: denied", "stat /Volumes/<volume>: denied"},
		{"no home", "/", "GET /api/matches", "GET /api/matches"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := string(redact([]byte(tc.in), tc.home)); got != tc.want {
				t.Errorf("redact(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestWriterRedactsEntries(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	w, err := Open(filepath.Join(home, "Logs"), 0)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()

	entry := "open " + home + "/ponder.db: denied\n"
	// io.MultiWriter stops at a writer that reports a short write.
	if n, err := w.Write([]byte(entry)); n != len(entry) || err != nil {
		t.Fatalf("Write = %d, %v; want %d, nil", n, err, len(entry))
	}
	if got := readFile(t, w.Path()); got != "open ~/ponder.db: denied\n" {
		t.Fatalf("log = %q", got)
	}
}

func TestOpenRedactsExistingLogs(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{FileName, BackupName} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("panic: open /Users/me/a.db\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	w, err := Open(dir, 0)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer w.Close()
	if _, err := w.Write([]byte("later\n")); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if got := readFile(t, w.Path()); got != "panic: open ~/a.db\nlater\n" {
		t.Errorf("active log = %q", got)
	}
	if got := readFile(t, filepath.Join(dir, BackupName)); got != "panic: open ~/a.db\n" {
		t.Errorf("backup log = %q", got)
	}
}
