//go:build darwin && cgo

package appstate

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLaunchedAtLogin(t *testing.T) {
	if LaunchedAtLogin(nil) {
		t.Fatal("no args reported as a login launch")
	}
	if LaunchedAtLogin([]string{"--version"}) {
		t.Fatal("unrelated flag reported as a login launch")
	}
	if !LaunchedAtLogin([]string{LoginLaunchFlag}) {
		t.Fatal("login flag not detected")
	}
}

func TestBundledLoginAgentPassesLoginFlag(t *testing.T) {
	raw := readFile(t, filepath.Join("..", "..", "build", "darwin", "LaunchAgents", loginAgentPlistName))
	for _, want := range []string{
		"<string>" + strings.TrimSuffix(loginAgentPlistName, ".plist") + "</string>",
		"<key>BundleProgram</key>\n\t<string>Contents/MacOS/Ponder</string>",
		"<string>Contents/MacOS/Ponder</string>\n\t\t<string>" + LoginLaunchFlag + "</string>",
	} {
		if !strings.Contains(raw, want) {
			t.Fatalf("bundled agent is missing %q:\n%s", want, raw)
		}
	}
}

func TestBundledAgentPath(t *testing.T) {
	got := bundledAgentPath("/Applications/Ponder.app/Contents/MacOS/Ponder")
	want := "/Applications/Ponder.app/Contents/Library/LaunchAgents/" + loginAgentPlistName
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

// fakeLoginItem models SMAppService: register fails while the user has the
// item switched off in System Settings.
type fakeLoginItem struct {
	state       loginItemState
	userBlocked bool
	registerErr error
	opened      bool
	calls       []string
}

func (f *fakeLoginItem) status() loginItemState { return f.state }

func (f *fakeLoginItem) register() error {
	f.calls = append(f.calls, "register")
	if f.registerErr != nil {
		return f.registerErr
	}
	if f.userBlocked {
		f.state = loginItemRequiresApproval
		return errors.New("Operation not permitted")
	}
	f.state = loginItemEnabled
	return nil
}

func (f *fakeLoginItem) unregister() error {
	f.calls = append(f.calls, "unregister")
	f.state = loginItemNotRegistered
	return nil
}

func (f *fakeLoginItem) openSettings() { f.opened = true }

func TestAutostartStatus(t *testing.T) {
	cases := []struct {
		state loginItemState
		want  AutostartStatus
	}{
		{loginItemEnabled, AutostartStatus{Supported: true, Enabled: true}},
		{loginItemNotRegistered, AutostartStatus{Supported: true}},
		{loginItemRequiresApproval, AutostartStatus{Supported: true, RequiresApproval: true, Note: approvalNote}},
		{loginItemUnavailable, AutostartStatus{Note: "launch at login works in the installed app"}},
	}
	for _, tc := range cases {
		if got := autostartStatus(&fakeLoginItem{state: tc.state}); got != tc.want {
			t.Errorf("state %d: got %+v, want %+v", tc.state, got, tc.want)
		}
	}
}

func TestSetAutostart(t *testing.T) {
	t.Run("enables", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemNotRegistered}
		if err := setAutostart(item, true); err != nil {
			t.Fatal(err)
		}
		if item.state != loginItemEnabled || item.opened {
			t.Fatalf("got state %d, opened settings %v", item.state, item.opened)
		}
	})

	t.Run("already enabled is left alone", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemEnabled}
		if err := setAutostart(item, true); err != nil {
			t.Fatal(err)
		}
		if len(item.calls) != 0 {
			t.Fatalf("unexpected calls %v", item.calls)
		}
	})

	t.Run("blocked by the user opens System Settings", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemRequiresApproval, userBlocked: true}
		if err := setAutostart(item, true); err != nil {
			t.Fatal(err)
		}
		if !item.opened {
			t.Fatal("System Settings not opened")
		}
	})

	t.Run("register failure is reported", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemNotRegistered, registerErr: errors.New("boom")}
		if err := setAutostart(item, true); err == nil || !strings.Contains(err.Error(), "boom") {
			t.Fatalf("got %v", err)
		}
	})

	t.Run("disables", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemRequiresApproval}
		if err := setAutostart(item, false); err != nil {
			t.Fatal(err)
		}
		if item.state != loginItemNotRegistered {
			t.Fatalf("got state %d", item.state)
		}
	})

	t.Run("build without the bundled agent", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemUnavailable}
		if err := setAutostart(item, true); err == nil {
			t.Fatal("expected an error")
		}
		if len(item.calls) != 0 {
			t.Fatalf("unexpected calls %v", item.calls)
		}
	})
}

func legacyPlist(program string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>dev.ixianlabs.ponder</string>
	<key>ProgramArguments</key>
	<array>
		<string>` + program + `</string>
		<string>--launched-at-login</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
</dict>
</plist>
`
}

func TestLegacyAgentProgram(t *testing.T) {
	got, ok := legacyAgentProgram([]byte(legacyPlist("/Applications/Ponder &amp; Co.app/Contents/MacOS/Ponder")))
	if !ok || got != "/Applications/Ponder & Co.app/Contents/MacOS/Ponder" {
		t.Fatalf("got %q, %v", got, ok)
	}
	if _, ok := legacyAgentProgram([]byte("<plist/>")); ok {
		t.Fatal("parsed a program from an agent without one")
	}
}

func TestRepairLegacyAgent(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "Ponder.app", "Contents", "MacOS", "Ponder")
	other := filepath.Join(dir, "Other.app", "Contents", "MacOS", "Ponder")
	writeFile(t, other, "")
	moved := filepath.Join(dir, "Gone.app", "Contents", "MacOS", "Ponder")

	cases := []struct {
		name         string
		program      string
		state        loginItemState
		wantState    loginItemState
		wantRemoved  bool
		wantRegister bool
	}{
		{"agent for this binary moves to the login item", exe, loginItemNotRegistered, loginItemEnabled, true, true},
		{"agent for a moved app is repaired", moved, loginItemNotRegistered, loginItemEnabled, true, true},
		{"already registered just drops the agent", exe, loginItemEnabled, loginItemEnabled, true, false},
		{"switched off by the user drops the agent", moved, loginItemRequiresApproval, loginItemRequiresApproval, true, false},
		{"agent for another copy is left alone", other, loginItemNotRegistered, loginItemNotRegistered, false, false},
		{"dev build leaves the agent", moved, loginItemUnavailable, loginItemUnavailable, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "agent.plist")
			writeFile(t, path, legacyPlist(tc.program))
			item := &fakeLoginItem{state: tc.state}
			if err := repairLegacyAgent(item, path, exe); err != nil {
				t.Fatal(err)
			}
			_, err := os.Stat(path)
			if removed := os.IsNotExist(err); removed != tc.wantRemoved {
				t.Fatalf("agent removed %v, want %v", removed, tc.wantRemoved)
			}
			if item.state != tc.wantState {
				t.Fatalf("state %d, want %d", item.state, tc.wantState)
			}
			if registered := len(item.calls) > 0; registered != tc.wantRegister {
				t.Fatalf("calls %v, want register %v", item.calls, tc.wantRegister)
			}
		})
	}

	t.Run("register failure keeps the agent", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "agent.plist")
		writeFile(t, path, legacyPlist(exe))
		item := &fakeLoginItem{state: loginItemNotRegistered, registerErr: errors.New("boom")}
		if err := repairLegacyAgent(item, path, exe); err == nil {
			t.Fatal("expected an error")
		}
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("agent removed after a failed register: %v", err)
		}
	})

	t.Run("missing agent is a no-op", func(t *testing.T) {
		item := &fakeLoginItem{state: loginItemNotRegistered}
		if err := repairLegacyAgent(item, filepath.Join(t.TempDir(), "agent.plist"), exe); err != nil {
			t.Fatal(err)
		}
		if len(item.calls) != 0 {
			t.Fatalf("unexpected calls %v", item.calls)
		}
	})
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
