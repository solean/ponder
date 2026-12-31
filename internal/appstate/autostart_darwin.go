//go:build darwin && cgo

package appstate

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework ServiceManagement
#include <stdlib.h>
#include "autostart_darwin.h"
*/
import "C"

import (
	"errors"
	"fmt"
	"html"
	"os"
	"path/filepath"
	"regexp"
	"unsafe"
)

// loginAgentPlistName is the agent bundled at
// Ponder.app/Contents/Library/LaunchAgents. Its BundleProgram is relative to
// the bundle, so the login item survives the app being moved or renamed, and
// the system drops it when the app is deleted. Only scripts/sign-macos.sh adds
// it, because it needs a Developer ID signature: the system pins an ad-hoc
// signature's hash at first registration, so every later build fails with a
// launch constraint violation.
const loginAgentPlistName = "dev.ixianlabs.ponder.login.plist"

// legacyAgentLabel names the LaunchAgent that older builds wrote to
// ~/Library/LaunchAgents with the app's absolute path.
const legacyAgentLabel = "dev.ixianlabs.ponder"

const approvalNote = "Turn on Ponder in System Settings → General → Login Items."

// loginItemState mirrors SMAppServiceStatus.
type loginItemState int

const (
	loginItemNotRegistered    loginItemState = 0
	loginItemEnabled          loginItemState = 1
	loginItemRequiresApproval loginItemState = 2
	// loginItemUnavailable means this build has no bundled agent: `go run`,
	// tests, and every bundle without a Developer ID signature. SMAppService
	// reports its "not found" status for a bundled agent too until it is first
	// registered, so serviceAgent checks the bundle itself.
	loginItemUnavailable loginItemState = 3
)

type loginItem interface {
	status() loginItemState
	register() error
	unregister() error
	openSettings()
}

type serviceAgent struct{}

func (serviceAgent) status() loginItemState {
	if _, err := os.Stat(bundledAgentPath(currentExecutable())); err != nil {
		return loginItemUnavailable
	}
	name := C.CString(loginAgentPlistName)
	defer C.free(unsafe.Pointer(name))
	state := loginItemState(C.ponderLoginAgentStatus(name))
	if state == loginItemUnavailable {
		return loginItemNotRegistered
	}
	return state
}

// bundledAgentPath is where the app bundle holding exe keeps its login agent.
func bundledAgentPath(exe string) string {
	return filepath.Join(filepath.Dir(filepath.Dir(exe)), "Library", "LaunchAgents", loginAgentPlistName)
}

func (serviceAgent) register() error {
	name := C.CString(loginAgentPlistName)
	defer C.free(unsafe.Pointer(name))
	var message *C.char
	if C.ponderLoginAgentRegister(name, &message) {
		return nil
	}
	return cError(message)
}

func (serviceAgent) unregister() error {
	name := C.CString(loginAgentPlistName)
	defer C.free(unsafe.Pointer(name))
	var message *C.char
	if C.ponderLoginAgentUnregister(name, &message) {
		return nil
	}
	return cError(message)
}

func (serviceAgent) openSettings() { C.ponderOpenLoginItemsSettings() }

func cError(message *C.char) error {
	if message == nil {
		return errors.New("unknown error")
	}
	defer C.free(unsafe.Pointer(message))
	return errors.New(C.GoString(message))
}

func GetAutostartStatus() AutostartStatus {
	return autostartStatus(serviceAgent{})
}

func autostartStatus(item loginItem) AutostartStatus {
	switch item.status() {
	case loginItemEnabled:
		return AutostartStatus{Supported: true, Enabled: true}
	case loginItemRequiresApproval:
		return AutostartStatus{Supported: true, RequiresApproval: true, Note: approvalNote}
	case loginItemNotRegistered:
		return AutostartStatus{Supported: true}
	default:
		return AutostartStatus{Note: "launch at login works in release builds"}
	}
}

func SetAutostart(enabled bool) (AutostartStatus, error) {
	item := serviceAgent{}
	if err := setAutostart(item, enabled); err != nil {
		return autostartStatus(item), err
	}
	if agentPath, err := legacyAgentPath(); err == nil {
		if err := removeLegacyAgent(agentPath, currentExecutable()); err != nil {
			return autostartStatus(item), err
		}
	}
	return autostartStatus(item), nil
}

func setAutostart(item loginItem, enabled bool) error {
	state := item.status()
	if state == loginItemUnavailable {
		return errors.New("launch at login works in release builds")
	}
	if !enabled {
		if state == loginItemNotRegistered {
			return nil
		}
		if err := item.unregister(); err != nil {
			return fmt.Errorf("remove login item: %w", err)
		}
		return nil
	}
	if state != loginItemEnabled {
		// Registering an item the user switched off in System Settings fails
		// and leaves it waiting for approval, which only the user can give.
		if err := item.register(); err != nil && item.status() != loginItemRequiresApproval {
			return fmt.Errorf("add login item: %w", err)
		}
	}
	if item.status() == loginItemRequiresApproval {
		item.openSettings()
	}
	return nil
}

// RepairAutostart moves an agent written by an older build to the system
// login item. It runs at startup, so an agent left pointing at a moved or
// renamed copy of the app is repaired the next time the app opens. Agents for
// another copy of the app that still exists are left alone, so a second copy
// never takes over the other's login item.
func RepairAutostart() error {
	agentPath, err := legacyAgentPath()
	if err != nil {
		return err
	}
	return repairLegacyAgent(serviceAgent{}, agentPath, currentExecutable())
}

func repairLegacyAgent(item loginItem, agentPath, exe string) error {
	ours, err := legacyAgentIsOurs(agentPath, exe)
	if err != nil || !ours {
		return err
	}
	switch item.status() {
	case loginItemUnavailable:
		// This build cannot hold a login item, so leave the agent for the
		// signed app to move.
		return nil
	case loginItemNotRegistered:
		if err := item.register(); err != nil {
			return fmt.Errorf("add login item: %w", err)
		}
	}
	return removeLegacyAgent(agentPath, exe)
}

// removeLegacyAgent deletes the legacy agent when it launches this binary or
// a binary that no longer exists.
func removeLegacyAgent(agentPath, exe string) error {
	ours, err := legacyAgentIsOurs(agentPath, exe)
	if err != nil || !ours {
		return err
	}
	if err := os.Remove(agentPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove legacy launch agent: %w", err)
	}
	return nil
}

func legacyAgentIsOurs(agentPath, exe string) (bool, error) {
	raw, err := os.ReadFile(agentPath)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("read legacy launch agent: %w", err)
	}
	program, ok := legacyAgentProgram(raw)
	if !ok {
		return true, nil
	}
	if exe != "" && program == exe {
		return true, nil
	}
	_, err = os.Stat(program)
	return os.IsNotExist(err), nil
}

var legacyProgramPattern = regexp.MustCompile(`<key>ProgramArguments</key>\s*<array>\s*<string>([^<]*)</string>`)

func legacyAgentProgram(raw []byte) (string, bool) {
	match := legacyProgramPattern.FindSubmatch(raw)
	if match == nil {
		return "", false
	}
	return html.UnescapeString(string(match[1])), true
}

func legacyAgentPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, "Library", "LaunchAgents", legacyAgentLabel+".plist"), nil
}

func currentExecutable() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		return resolved
	}
	return exe
}
