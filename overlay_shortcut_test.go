package main

import (
	"bytes"
	"errors"
	"log"
	"slices"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/appstate"
)

func TestOverlayShortcutStepFor(t *testing.T) {
	tests := []struct {
		name                                           string
		hasContent, arenaFrontmost, registered, failed bool
		want                                           overlayShortcutStep
	}{
		{name: "idle", want: overlayShortcutKeep},
		{name: "Arena in front without a match", arenaFrontmost: true, want: overlayShortcutKeep},
		{name: "match behind another app", hasContent: true, want: overlayShortcutKeep},
		{name: "match in front", hasContent: true, arenaFrontmost: true, want: overlayShortcutRegister},
		{name: "already held", hasContent: true, arenaFrontmost: true, registered: true, want: overlayShortcutKeep},
		{name: "Arena loses focus", hasContent: true, registered: true, want: overlayShortcutRelease},
		{name: "match ends", arenaFrontmost: true, registered: true, want: overlayShortcutRelease},
		{name: "rejected is not retried in place", hasContent: true, arenaFrontmost: true, failed: true, want: overlayShortcutKeep},
		{name: "rejection ends with the activation", hasContent: true, failed: true, want: overlayShortcutRelease},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := overlayShortcutStepFor(tt.hasContent, tt.arenaFrontmost, tt.registered, tt.failed); got != tt.want {
				t.Fatalf("overlayShortcutStepFor() = %d, want %d", got, tt.want)
			}
		})
	}
}

func TestOverlayHasContent(t *testing.T) {
	all := appstate.DefaultOverlaySettings()
	onlyRatings := all
	onlyRatings.DraftCardBadges = false
	onlyBadges := all
	onlyBadges.ShowDraft = false
	noDraft := onlyBadges
	noDraft.DraftCardBadges = false
	noMatch := all
	noMatch.ShowMana, noMatch.ShowDeck, noMatch.ShowOpponent = false, false, false
	onlyMana := noMatch
	onlyMana.ShowMana = true

	tests := []struct {
		name                 string
		settings             appstate.OverlaySettings
		matchLive, draftLive bool
		want                 bool
	}{
		{name: "nothing live", settings: all},
		{name: "match", settings: all, matchLive: true, want: true},
		{name: "match with one panel", settings: onlyMana, matchLive: true, want: true},
		{name: "match with every panel off", settings: noMatch, matchLive: true},
		{name: "draft", settings: all, draftLive: true, want: true},
		{name: "draft with only the ratings panel", settings: onlyRatings, draftLive: true, want: true},
		{name: "draft with only card badges", settings: onlyBadges, draftLive: true, want: true},
		{name: "draft with both off", settings: noDraft, draftLive: true},
		{name: "draft wins over a stale match", settings: noDraft, matchLive: true, draftLive: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := overlayHasContent(tt.settings, tt.matchLive, tt.draftLive); got != tt.want {
				t.Fatalf("overlayHasContent() = %t, want %t", got, tt.want)
			}
		})
	}
}

// fakeRegistrar rejects the accelerators in taken, as if another app held them.
type fakeRegistrar struct {
	held     []string
	taken    map[string]bool
	attempts int
}

func (f *fakeRegistrar) Register(accelerator string, _ func()) error {
	f.attempts++
	if f.taken[accelerator] || f.IsRegistered(accelerator) {
		return errors.New("already registered")
	}
	f.held = append(f.held, accelerator)
	return nil
}

func (f *fakeRegistrar) Unregister(accelerator string) error {
	if !f.IsRegistered(accelerator) {
		return errors.New("not registered")
	}
	f.held = slices.DeleteFunc(f.held, func(held string) bool { return held == accelerator })
	return nil
}

func (f *fakeRegistrar) IsRegistered(accelerator string) bool {
	return slices.Contains(f.held, accelerator)
}

func newTestShortcutBinding(registrar *fakeRegistrar) *overlayShortcutBinding {
	binding := &overlayShortcutBinding{registrar: registrar, onPress: func() {}}
	binding.configure("Cmd+Shift+O")
	return binding
}

func TestOverlayShortcutFollowsArena(t *testing.T) {
	registrar := &fakeRegistrar{}
	binding := newTestShortcutBinding(registrar)
	for i, step := range []struct {
		hasContent, arenaFrontmost, held bool
	}{
		{false, false, false},
		{false, true, false},
		{true, true, true},
		{true, true, true},
		{true, false, false},
		{true, true, true},
		{false, true, false},
	} {
		binding.sync(step.hasContent, step.arenaFrontmost)
		if held := registrar.IsRegistered("Cmd+Shift+O"); held != step.held {
			t.Fatalf("step %d: held = %t, want %t", i, held, step.held)
		}
	}
	if registrar.attempts != 2 {
		t.Fatalf("registered %d times, want 2", registrar.attempts)
	}
}

func TestOverlayShortcutTakenByAnotherApp(t *testing.T) {
	var logs bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(previous)

	registrar := &fakeRegistrar{taken: map[string]bool{"Cmd+Shift+O": true}}
	binding := newTestShortcutBinding(registrar)
	for range 3 { // Three activations, each lasting several ticks.
		for range 5 {
			binding.sync(true, true)
		}
		binding.sync(true, false)
	}
	if registrar.attempts != 3 {
		t.Fatalf("tried %d times, want once per activation", registrar.attempts)
	}
	if count := strings.Count(logs.String(), "\n"); count != 1 {
		t.Fatalf("logged %d lines, want 1:\n%s", count, logs.String())
	}
	if binding.label != "" {
		t.Fatalf("label = %q while unavailable", binding.label)
	}

	registrar.taken = nil
	binding.sync(true, true)
	if !registrar.IsRegistered("Cmd+Shift+O") || binding.label != "Cmd+Shift+O" {
		t.Fatalf("not recovered: held = %v, label = %q", registrar.held, binding.label)
	}
}

func TestOverlayShortcutChange(t *testing.T) {
	for _, active := range []bool{false, true} {
		registrar := &fakeRegistrar{taken: map[string]bool{"Cmd+Shift+T": true}}
		binding := newTestShortcutBinding(registrar)
		binding.sync(active, active)

		if err := binding.change("Cmd+Shift+T"); err == nil {
			t.Fatalf("active=%t: taken shortcut accepted", active)
		}
		if binding.shortcut != "Cmd+Shift+O" || registrar.IsRegistered("Cmd+Shift+O") != active {
			t.Fatalf("active=%t: rejected change left shortcut %q, held %v", active, binding.shortcut, registrar.held)
		}

		if err := binding.change("Cmd+Shift+P"); err != nil {
			t.Fatal(err)
		}
		want := []string{}
		if active {
			want = []string{"Cmd+Shift+P"}
		}
		if !slices.Equal(registrar.held, want) {
			t.Fatalf("active=%t: held %v after change, want %v", active, registrar.held, want)
		}

		binding.sync(true, true)
		if !slices.Equal(registrar.held, []string{"Cmd+Shift+P"}) {
			t.Fatalf("active=%t: held %v in a match", active, registrar.held)
		}
	}
}
