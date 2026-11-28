package appstate

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestLocateArenaInFindsFirstInstalledApp(t *testing.T) {
	dir := t.TempDir()
	missing := filepath.Join(dir, "Missing", "MTGA.app")
	steam := filepath.Join(dir, "Steam", "MTGA.app")
	if err := os.MkdirAll(steam, 0o755); err != nil {
		t.Fatal(err)
	}

	status := locateArenaIn([]string{missing, steam})
	if !status.Installed || status.AppPath != steam {
		t.Fatalf("status = %+v, want installed at %s", status, steam)
	}
	if status.Running != nil {
		t.Fatalf("Running = %v, want unknown", *status.Running)
	}
	if status.CanLaunch != (runtime.GOOS == "darwin") {
		t.Fatalf("CanLaunch = %v on %s", status.CanLaunch, runtime.GOOS)
	}
}

func TestLocateArenaInIgnoresFilesAndMissingPaths(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "MTGA.app")
	if err := os.WriteFile(file, []byte("not a bundle"), 0o644); err != nil {
		t.Fatal(err)
	}

	status := locateArenaIn([]string{file, filepath.Join(dir, "nope.app")})
	if status.Installed || status.AppPath != "" || status.CanLaunch {
		t.Fatalf("status = %+v, want not installed", status)
	}
}
