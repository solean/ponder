package appstate

import "testing"

func TestInTrash(t *testing.T) {
	const program = "/Ponder.app/Contents/MacOS/Ponder"
	for path, want := range map[string]bool{
		"/Users/me/.Trash" + program:             true,
		"/Users/me/.Trash/Old apps" + program:    true,
		"/Volumes/Backup/.Trashes/501" + program: true,
		"/Applications" + program:                false,
		"/Users/me/Applications" + program:       false,
		"/Users/me/My.Trash" + program:           false,
		"/Users/me/.Trash-tools" + program:       false,
		"":                                       false,
	} {
		if got := InTrash(path); got != want {
			t.Errorf("InTrash(%q) = %v, want %v", path, got, want)
		}
	}
}
