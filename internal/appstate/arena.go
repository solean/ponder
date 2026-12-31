package appstate

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// ArenaBundleID identifies the MTG Arena client on macOS.
const ArenaBundleID = "com.wizards.mtga"

// ArenaStatus says whether MTG Arena is on this Mac, for the setup checklist.
type ArenaStatus struct {
	Installed bool   `json:"installed"`
	AppPath   string `json:"appPath,omitempty"`
	// Running is nil when this build can't tell, as in headless serve mode.
	Running *bool `json:"running,omitempty"`
	// CanLaunch reports whether Ponder can open Arena for the user.
	CanLaunch bool `json:"canLaunch"`
}

// ArenaLocator reports where Arena is installed. The desktop app supplies one
// backed by Launch Services; LocateArena is the portable fallback.
type ArenaLocator func() ArenaStatus

// ArenaDeckView is how Arena shows the deck being drafted, which decides where
// it puts the pack. It is empty when Arena's choice isn't known.
type ArenaDeckView string

const (
	ArenaDeckViewColumn ArenaDeckView = "column"
	ArenaDeckViewList   ArenaDeckView = "list"
)

// arenaAppPaths lists where the Wizards, Epic, and Steam installers put Arena.
func arenaAppPaths(home string) []string {
	paths := []string{
		"/Applications/MTGA.app",
		"/Users/Shared/Epic Games/MagicTheGathering/MTGA.app",
	}
	if home != "" {
		paths = append(paths,
			filepath.Join(home, "Applications", "MTGA.app"),
			filepath.Join(home, "Library", "Application Support", "Steam", "steamapps", "common", "MTGA", "MTGA.app"),
		)
	}
	return paths
}

// LocateArena checks the usual install locations. It can't tell whether Arena
// is running, so Running stays nil.
func LocateArena() ArenaStatus {
	home, _ := os.UserHomeDir()
	return locateArenaIn(arenaAppPaths(home))
}

func locateArenaIn(paths []string) ArenaStatus {
	status := ArenaStatus{CanLaunch: runtime.GOOS == "darwin"}
	for _, path := range paths {
		if info, err := os.Stat(path); err == nil && info.IsDir() {
			status.Installed = true
			status.AppPath = path
			break
		}
	}
	if !status.Installed {
		status.CanLaunch = false
	}
	return status
}

// LaunchArena opens MTG Arena by its bundle ID, wherever it is installed.
func LaunchArena() error {
	if runtime.GOOS != "darwin" {
		return errors.New("opening Arena is only supported on macOS")
	}
	return exec.Command("open", "-b", ArenaBundleID).Run()
}
