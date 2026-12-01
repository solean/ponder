package ai

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestStatusFindsCLIInstalledAfterFirstCheck(t *testing.T) {
	provider := newCLIProvider(nil)
	isolateLocator(t, provider.cli, "")
	home := provider.cli.homeDir()

	missing := provider.Status(context.Background())
	if missing.Installed || missing.Detail != claudeNotFound {
		t.Fatalf("status before install = %+v, want not found", missing)
	}

	writeFakeCLIIn(t, filepath.Join(home, ".local", "bin"), "claude", fakeVersionHandler+"exit 2\n")
	found := provider.Status(context.Background())
	if !found.Installed || found.Version != "fake 1.0" {
		t.Fatalf("status after install = %+v, want installed fake 1.0", found)
	}
	if found.CLIPath != filepath.Join(home, ".local", "bin", "claude") {
		t.Fatalf("cli path = %q", found.CLIPath)
	}
}

func TestBothProvidersSearchNvmVoltaAndNpmGlobal(t *testing.T) {
	cases := []struct {
		name string
		dir  func(home string) string
	}{
		{"nvm", func(home string) string { return filepath.Join(home, ".nvm", "versions", "node", "v22.1.0", "bin") }},
		{"volta", func(home string) string { return filepath.Join(home, ".volta", "bin") }},
		{"npm-global", func(home string) string { return filepath.Join(home, ".npm-global", "bin") }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			claude := newCLIProvider(nil)
			codex := newCodexCLIProvider(nil)
			for _, located := range []struct {
				locator *cliLocator
				status  func() ProviderStatus
			}{
				{claude.cli, func() ProviderStatus { return claude.Status(context.Background()) }},
				{codex.cli, func() ProviderStatus { return codex.Status(context.Background()) }},
			} {
				isolateLocator(t, located.locator, "")
				dir := tc.dir(located.locator.homeDir())
				want := writeFakeCLIIn(t, dir, located.locator.name, fakeVersionHandler+"exit 1\n")
				if got := located.status().CLIPath; got != want {
					t.Errorf("%s via %s: cli path = %q, want %q", located.locator.name, tc.name, got, want)
				}
			}
		})
	}
}

func TestNvmPrefersNewestNodeVersion(t *testing.T) {
	home := t.TempDir()
	for _, version := range []string{"v9.11.2", "v22.1.0", "v18.20.4", "system"} {
		if err := os.MkdirAll(filepath.Join(home, ".nvm", "versions", "node", version, "bin"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	dirs := nvmBinDirs(home)
	var got []string
	for _, dir := range dirs {
		got = append(got, filepath.Base(filepath.Dir(dir)))
	}
	want := []string{"v22.1.0", "v18.20.4", "v9.11.2", "system"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("nvm order = %v, want %v", got, want)
	}
}

// An npm-installed CLI starts with `#!/usr/bin/env node`. Under Finder's
// minimal PATH node is missing, so the CLI must run with the login-shell PATH.
func TestCLIRunsWithLoginShellPath(t *testing.T) {
	nodeDir := t.TempDir()
	interpreter := "ponder-test-node"
	if err := os.WriteFile(filepath.Join(nodeDir, interpreter), []byte("#!/bin/sh\necho \"node-run fake 2.0\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	cliDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(cliDir, "claude"), []byte("#!/usr/bin/env "+interpreter+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	withoutShell := newCLIProvider(nil)
	isolateLocator(t, withoutShell.cli, cliDir)
	broken := withoutShell.Status(context.Background())
	if !broken.Installed || broken.Version != "" || !strings.Contains(broken.Detail, "could not run") {
		t.Fatalf("status without login PATH = %+v, want found but not runnable", broken)
	}

	shell := newLoginShellPath(func(context.Context) (string, error) { return nodeDir, nil })
	withShell := newCLIProvider(shell)
	isolateLocator(t, withShell.cli, cliDir)
	withShell.cli.shell = shell
	status := withShell.Status(context.Background())
	if status.Version != "node-run fake 2.0" {
		t.Fatalf("status with login PATH = %+v, want version from node-run CLI", status)
	}

	env := withShell.cli.commandEnv(status.CLIPath)
	var path string
	for _, entry := range env {
		if strings.HasPrefix(entry, "PATH=") {
			if path != "" {
				t.Fatalf("command env has more than one PATH entry")
			}
			path = strings.TrimPrefix(entry, "PATH=")
		}
	}
	dirs := filepath.SplitList(path)
	if len(dirs) < 2 || dirs[0] != cliDir || dirs[1] != nodeDir {
		t.Fatalf("command PATH = %q, want CLI dir then login-shell dirs first", path)
	}
}

func TestLocatorCachesVersionUntilBinaryChanges(t *testing.T) {
	dir := t.TempDir()
	countPath := filepath.Join(t.TempDir(), "count")
	body := `if [ "${1:-}" = "--version" ]; then echo x >> "` + countPath + `"; echo "fake 1.0"; exit 0; fi
`
	cliPath := writeFakeCLIIn(t, dir, "ponder-test-cli", body)
	locator := newCLILocator("ponder-test-cli", "Test CLI", "missing", nil)
	isolateLocator(t, locator, dir)

	versionRuns := func() int {
		data, _ := os.ReadFile(countPath)
		return strings.Count(string(data), "x")
	}
	for range 3 {
		if install := locator.discover(); install.version != "fake 1.0" {
			t.Fatalf("install = %+v", install)
		}
	}
	if runs := versionRuns(); runs != 1 {
		t.Fatalf("--version ran %d times, want 1 while unchanged", runs)
	}

	// An upgrade in place changes the binary; the version is re-read.
	if err := os.WriteFile(cliPath, []byte("#!/bin/sh\n"+body+"# upgraded\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	locator.discover()
	if runs := versionRuns(); runs != 2 {
		t.Fatalf("--version ran %d times after upgrade, want 2", runs)
	}

	// Uninstalling clears the result.
	if err := os.Remove(cliPath); err != nil {
		t.Fatal(err)
	}
	if install := locator.discover(); install.path != "" || install.detail != "missing" {
		t.Fatalf("install after removal = %+v, want not found", install)
	}
}

func TestLoginShellPathCachesSuccess(t *testing.T) {
	var calls atomic.Int32
	shell := newLoginShellPath(func(context.Context) (string, error) {
		calls.Add(1)
		return " /opt/custom/bin:/usr/bin\n", nil
	})
	for range 3 {
		if got := shell.Get(); got != "/opt/custom/bin:/usr/bin" {
			t.Fatalf("path = %q", got)
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("resolver called %d times, want 1", calls.Load())
	}
}

func TestLoginShellPathRetriesFailureAfterInterval(t *testing.T) {
	var calls atomic.Int32
	now := time.Unix(1000, 0)
	shell := newLoginShellPath(func(context.Context) (string, error) {
		if calls.Add(1) == 1 {
			return "", errors.New("shell broke")
		}
		return "/opt/custom/bin", nil
	})
	shell.now = func() time.Time { return now }

	if got := shell.Get(); got != "" {
		t.Fatalf("first path = %q, want empty on failure", got)
	}
	if got := shell.Get(); got != "" || calls.Load() != 1 {
		t.Fatalf("path within retry interval = %q after %d calls, want cached failure", got, calls.Load())
	}
	now = now.Add(loginShellRetryInterval)
	if got := shell.Get(); got != "/opt/custom/bin" {
		t.Fatalf("path after retry interval = %q", got)
	}
}

func TestLoginShellPathTimesOut(t *testing.T) {
	shell := newLoginShellPath(func(ctx context.Context) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	})
	shell.timeout = 20 * time.Millisecond
	start := time.Now()
	if got := shell.Get(); got != "" {
		t.Fatalf("path = %q, want empty after timeout", got)
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Get took %s, want it bounded by the timeout", elapsed)
	}
}

func TestExtractMarkedPathIgnoresShellNoise(t *testing.T) {
	out := []byte("Welcome back!\n" + loginShellPathMarker + "/a/bin:/b/bin\n" + loginShellPathMarker + "bye\n")
	got, ok := extractMarkedPath(out)
	if !ok || got != "/a/bin:/b/bin" {
		t.Fatalf("extract = %q, %v", got, ok)
	}
	if _, ok := extractMarkedPath([]byte("no markers here")); ok {
		t.Fatal("extract without markers succeeded")
	}
}

func TestResolveLoginShellPathRunsShell(t *testing.T) {
	if _, err := os.Stat("/bin/sh"); err != nil {
		t.Skip("no /bin/sh")
	}
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("HOME", t.TempDir())
	t.Setenv("ENV", "")
	t.Setenv("PATH", "/usr/bin:/bin:/ponder-test-marker-dir")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	path, err := resolveLoginShellPath(ctx)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if !strings.Contains(path, "/ponder-test-marker-dir") {
		t.Fatalf("login PATH = %q, want inherited entries preserved", path)
	}
}
