package ai

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// loginShellTimeout bounds the login-shell PATH probe. Heavy shell configs
	// can be slow, but a stuck rc file must never hang the Settings page.
	loginShellTimeout = 5 * time.Second
	// loginShellRetryInterval spaces out retries after a failed probe so a
	// broken shell config does not add the timeout to every status check.
	loginShellRetryInterval = time.Minute
	cliVersionTimeout       = 10 * time.Second
	loginShellPathMarker    = "__PONDER_LOGIN_PATH__"
)

// fallbackSystemDirs keep basic tools reachable when neither the process nor
// the login shell supplies a usable PATH.
var fallbackSystemDirs = []string{
	"/opt/homebrew/bin",
	"/usr/local/bin",
	"/usr/bin",
	"/bin",
	"/usr/sbin",
	"/sbin",
}

// loginShellPath caches the PATH from the user's login shell. Apps launched
// from Finder inherit launchd's minimal PATH, which lacks Homebrew, nvm and
// friends, so both CLI lookup and CLI runs (npm CLIs start with
// `#!/usr/bin/env node`) need the shell's PATH instead.
type loginShellPath struct {
	resolve       func(context.Context) (string, error)
	timeout       time.Duration
	retryInterval time.Duration
	now           func() time.Time

	mu       sync.Mutex
	resolved bool
	path     string
	failedAt time.Time
}

func newLoginShellPath(resolve func(context.Context) (string, error)) *loginShellPath {
	return &loginShellPath{
		resolve:       resolve,
		timeout:       loginShellTimeout,
		retryInterval: loginShellRetryInterval,
		now:           time.Now,
	}
}

// Get returns the login-shell PATH, or "" when it could not be resolved. A
// successful result is cached for the process lifetime; failures are retried
// at most once per retry interval.
func (s *loginShellPath) Get() string {
	if s == nil || s.resolve == nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.resolved {
		return s.path
	}
	if !s.failedAt.IsZero() && s.now().Sub(s.failedAt) < s.retryInterval {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()
	path, err := s.resolve(ctx)
	path = strings.TrimSpace(path)
	if err != nil || path == "" {
		s.failedAt = s.now()
		return ""
	}
	s.resolved = true
	s.path = path
	return path
}

// resolveLoginShellPath asks the user's shell for its PATH. The shell runs as
// an interactive login shell so both profile and rc files apply (nvm installs
// itself into .zshrc). Output is bracketed by markers because rc files may
// print banners; printenv keeps the result colon-separated even for fish.
func resolveLoginShellPath(ctx context.Context) (string, error) {
	shell := strings.TrimSpace(os.Getenv("SHELL"))
	if shell == "" {
		shell = "/bin/zsh"
	}
	script := fmt.Sprintf("printf '%%s' '%[1]s'; /usr/bin/printenv PATH; printf '%%s' '%[1]s'", loginShellPathMarker)
	cmd := exec.CommandContext(ctx, shell, "-l", "-i", "-c", script)
	cmd.Stdin = nil // /dev/null: rc files must not wait for input
	cmd.Dir = os.TempDir()
	// Background helpers started by rc files can hold stdout open; don't wait
	// on them past the timeout.
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if path, ok := extractMarkedPath(out); ok {
		return path, nil
	}
	if err != nil {
		return "", fmt.Errorf("login shell %s: %w", shell, err)
	}
	return "", errors.New("login shell printed no PATH")
}

func extractMarkedPath(out []byte) (string, bool) {
	text := string(out)
	start := strings.Index(text, loginShellPathMarker)
	if start < 0 {
		return "", false
	}
	rest := text[start+len(loginShellPathMarker):]
	end := strings.Index(rest, loginShellPathMarker)
	if end < 0 {
		return "", false
	}
	path := strings.TrimSpace(rest[:end])
	return path, path != ""
}

// cliInstall is one discovery result.
type cliInstall struct {
	path    string
	version string
	detail  string
}

// cliLocator finds one CLI across the shared install locations and re-checks
// on every call, so installs made while the app is open are picked up. Only a
// successful `--version` is cached, keyed by the binary's path, size and
// modification time.
type cliLocator struct {
	name string
	// label names the CLI in user-facing messages, e.g. "Claude Code CLI".
	label    string
	notFound string
	shell    *loginShellPath
	// home and processPath default to the real environment; tests override them.
	home        func() string
	processPath func() string

	mu       sync.Mutex
	cached   cliInstall
	cachedID string
}

func newCLILocator(name, label, notFound string, shell *loginShellPath) *cliLocator {
	return &cliLocator{name: name, label: label, notFound: notFound, shell: shell}
}

func (l *cliLocator) homeDir() string {
	if l.home != nil {
		return l.home()
	}
	home, _ := os.UserHomeDir()
	return home
}

func (l *cliLocator) currentProcessPath() string {
	if l.processPath != nil {
		return l.processPath()
	}
	return os.Getenv("PATH")
}

// searchPath is the PATH used both to find the CLI and to run it: the login
// shell's PATH, then the process PATH, then common install locations.
func (l *cliLocator) searchPath() []string {
	var dirs []string
	dirs = append(dirs, filepath.SplitList(l.shell.Get())...)
	dirs = append(dirs, filepath.SplitList(l.currentProcessPath())...)
	dirs = append(dirs, cliInstallDirs(l.homeDir())...)
	dirs = append(dirs, fallbackSystemDirs...)
	return dedupeDirs(dirs)
}

// cliInstallDirs lists where Claude Code and Codex are commonly installed.
// Both providers search the same list.
func cliInstallDirs(home string) []string {
	var dirs []string
	if home != "" {
		dirs = append(dirs,
			filepath.Join(home, ".claude", "local"),
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".bun", "bin"),
			filepath.Join(home, ".volta", "bin"),
			filepath.Join(home, ".npm-global", "bin"),
		)
		dirs = append(dirs, nvmBinDirs(home)...)
	}
	return append(dirs, "/opt/homebrew/bin", "/usr/local/bin")
}

// nvmBinDirs lists nvm-managed Node bin directories, newest version first.
func nvmBinDirs(home string) []string {
	root := filepath.Join(home, ".nvm", "versions", "node")
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var versions []string
	for _, entry := range entries {
		if entry.IsDir() {
			versions = append(versions, entry.Name())
		}
	}
	sort.SliceStable(versions, func(i, j int) bool {
		return compareNodeVersions(versions[i], versions[j]) > 0
	})
	dirs := make([]string, 0, len(versions))
	for _, version := range versions {
		dirs = append(dirs, filepath.Join(root, version, "bin"))
	}
	return dirs
}

// compareNodeVersions orders "v22.3.0" style names numerically; unparsable
// names sort after parsable ones.
func compareNodeVersions(a, b string) int {
	pa, okA := parseNodeVersion(a)
	pb, okB := parseNodeVersion(b)
	switch {
	case okA && !okB:
		return 1
	case !okA && okB:
		return -1
	case !okA && !okB:
		return strings.Compare(a, b)
	}
	for i := range pa {
		if pa[i] != pb[i] {
			if pa[i] > pb[i] {
				return 1
			}
			return -1
		}
	}
	return 0
}

func parseNodeVersion(name string) ([3]int, bool) {
	var parts [3]int
	fields := strings.Split(strings.TrimPrefix(name, "v"), ".")
	if len(fields) == 0 || len(fields) > 3 {
		return parts, false
	}
	for i, field := range fields {
		n, err := strconv.Atoi(field)
		if err != nil {
			return parts, false
		}
		parts[i] = n
	}
	return parts, true
}

func dedupeDirs(dirs []string) []string {
	seen := make(map[string]bool, len(dirs))
	out := make([]string, 0, len(dirs))
	for _, dir := range dirs {
		dir = strings.TrimSpace(dir)
		if dir == "" || !filepath.IsAbs(dir) || seen[dir] {
			continue
		}
		seen[dir] = true
		out = append(out, dir)
	}
	return out
}

func findExecutable(name string, dirs []string) (string, os.FileInfo) {
	for _, dir := range dirs {
		candidate := filepath.Join(dir, name)
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() || info.Mode().Perm()&0o111 == 0 {
			continue
		}
		return candidate, info
	}
	return "", nil
}

// commandEnv returns the environment for running the CLI at cliPath. The CLI's
// own directory leads PATH so an nvm or Volta install finds its `node`.
func (l *cliLocator) commandEnv(cliPath string) []string {
	dirs := l.searchPath()
	if cliPath != "" {
		dirs = dedupeDirs(append([]string{filepath.Dir(cliPath)}, dirs...))
	}
	return withPath(os.Environ(), strings.Join(dirs, string(os.PathListSeparator)))
}

func withPath(env []string, path string) []string {
	out := make([]string, 0, len(env)+1)
	for _, entry := range env {
		if strings.HasPrefix(entry, "PATH=") {
			continue
		}
		out = append(out, entry)
	}
	return append(out, "PATH="+path)
}

// command builds an exec.Cmd for the CLI with the resolved PATH.
func (l *cliLocator) command(ctx context.Context, cliPath string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, cliPath, args...)
	cmd.Env = l.commandEnv(cliPath)
	return cmd
}

// discover locates the CLI and verifies it runs. It is cheap when nothing
// changed: a directory scan plus the cached version.
func (l *cliLocator) discover() cliInstall {
	l.mu.Lock()
	defer l.mu.Unlock()

	path, info := findExecutable(l.name, l.searchPath())
	if path == "" {
		l.cached, l.cachedID = cliInstall{}, ""
		return cliInstall{detail: l.notFound}
	}
	id := fmt.Sprintf("%s|%d|%d", path, info.Size(), info.ModTime().UnixNano())
	if id == l.cachedID && l.cached.version != "" {
		return l.cached
	}

	ctx, cancel := context.WithTimeout(context.Background(), cliVersionTimeout)
	defer cancel()
	out, err := l.command(ctx, path, "--version").CombinedOutput()
	if err != nil {
		l.cached, l.cachedID = cliInstall{}, ""
		return cliInstall{
			path: path,
			detail: fmt.Sprintf(
				"Found %s at %s, but it could not run. Update or reinstall %s. Details: %s",
				l.label,
				path,
				l.label,
				commandSummary(err, out),
			),
		}
	}
	l.cached = cliInstall{path: path, version: strings.TrimSpace(string(bytes.TrimSpace(out)))}
	l.cachedID = id
	return l.cached
}
