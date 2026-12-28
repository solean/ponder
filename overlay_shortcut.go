package main

import (
	"fmt"
	"log"
	"sync"

	"github.com/solean/ponder/internal/appstate"
)

type overlayShortcutStep int

const (
	// overlayShortcutKeep: the registration already matches the state.
	overlayShortcutKeep overlayShortcutStep = iota
	overlayShortcutRegister
	// overlayShortcutRelease: give the keys back to other apps.
	overlayShortcutRelease
)

// overlayShortcutStepFor decides whether Ponder should hold the system-wide
// shortcut. While held, no other app receives those keys, so it is held only
// when a press has a visible effect: Arena is frontmost and the overlay has
// something to show. The hidden flag is deliberately not an input, because the
// shortcut is also how a hidden overlay comes back.
//
// failed means this activation's attempt was rejected. It is not repeated until
// a release ends the activation.
func overlayShortcutStepFor(hasContent, arenaFrontmost, registered, failed bool) overlayShortcutStep {
	usable := hasContent && arenaFrontmost
	switch {
	case usable && !registered && !failed:
		return overlayShortcutRegister
	case !usable && (registered || failed):
		return overlayShortcutRelease
	default:
		return overlayShortcutKeep
	}
}

// overlayHasContent reports whether the overlay page has a panel to draw. Like
// the page, it lets a live draft win over a match still marked in progress.
func overlayHasContent(settings appstate.OverlaySettings, matchLive, draftLive bool) bool {
	if draftLive {
		return settings.ShowDraft || settings.DraftCardBadges
	}
	return matchLive && (settings.ShowMana || settings.ShowDeck || settings.ShowOpponent)
}

// shortcutRegistrar is the part of Wails' GlobalShortcutManager used here. It
// moves each native call to the main thread and waits for it.
type shortcutRegistrar interface {
	Register(accelerator string, callback func()) error
	Unregister(accelerator string) error
	IsRegistered(accelerator string) bool
}

// overlayShortcutBinding owns the system-wide registration of the overlay
// shortcut.
type overlayShortcutBinding struct {
	// mu is held across calls that wait for the main thread, so methods must
	// never be called on the main thread.
	mu        sync.Mutex
	registrar shortcutRegistrar
	onPress   func()
	// onLabel receives the shortcut to show in menus, or "" while another app
	// holds it.
	onLabel func(shortcut string)

	shortcut   string
	label      string
	registered bool
	failed     bool
}

func (b *overlayShortcutBinding) setLabel(label string) {
	if label == b.label {
		return
	}
	b.label = label
	if b.onLabel != nil {
		b.onLabel(label)
	}
}

// configure sets the saved shortcut at startup without registering it.
func (b *overlayShortcutBinding) configure(shortcut string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.shortcut = shortcut
	b.setLabel(shortcut)
}

// sync registers or releases the shortcut to match the current state.
func (b *overlayShortcutBinding) sync(hasContent, arenaFrontmost bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.registrar == nil || b.shortcut == "" {
		return
	}
	switch overlayShortcutStepFor(hasContent, arenaFrontmost, b.registered, b.failed) {
	case overlayShortcutRegister:
		if err := b.registrar.Register(b.shortcut, b.onPress); err != nil {
			b.failed = true
			// The empty label outlives this activation, so a shortcut that
			// stays taken is logged once rather than on every return to Arena.
			if b.label != "" {
				log.Printf("overlay shortcut unavailable: %v; use the Overlay menu", err)
			}
			b.setLabel("")
			return
		}
		b.registered = true
		b.setLabel(b.shortcut)
	case overlayShortcutRelease:
		if b.registered {
			if err := b.registrar.Unregister(b.shortcut); err != nil {
				log.Printf("release overlay shortcut: %v", err)
			}
		}
		b.registered, b.failed = false, false
	}
}

// change replaces the shortcut from settings. The replacement is registered
// first, so a rejected one is reported and leaves the current one in place.
// Usually Ponder is in front at that point and holds nothing, so the
// replacement is released again right away.
func (b *overlayShortcutBinding) change(shortcut string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if shortcut == b.shortcut {
		return nil
	}
	if b.registrar != nil {
		if b.registered && b.registrar.IsRegistered(shortcut) {
			return fmt.Errorf("shortcut is already registered; use the existing shortcut spelling %s", b.shortcut)
		}
		if err := b.registrar.Register(shortcut, b.onPress); err != nil {
			return fmt.Errorf("overlay shortcut unavailable: %w", err)
		}
		release := shortcut
		if b.registered {
			release = b.shortcut
		}
		if err := b.registrar.Unregister(release); err != nil {
			if b.registered {
				_ = b.registrar.Unregister(shortcut)
			}
			b.registered = false
			return fmt.Errorf("replace overlay shortcut: %w", err)
		}
	}
	b.shortcut = shortcut
	b.failed = false
	b.setLabel(shortcut)
	return nil
}
