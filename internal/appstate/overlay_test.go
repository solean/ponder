package appstate

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func overlayTestService(t *testing.T) *Service {
	t.Helper()
	return &Service{configPath: filepath.Join(t.TempDir(), "config.json"), defaultPoll: time.Second, config: normalizeConfig(Config{LogPath: "my-log", IncludePrev: true}, time.Second)}
}

func TestOverlaySettingsPersistenceAndRuntimePreservation(t *testing.T) {
	s := overlayTestService(t)
	if got := s.OverlaySettings(); got != DefaultOverlaySettings() {
		t.Fatalf("defaults = %+v", got)
	}
	next := s.OverlaySettings()
	next.ShowDeck = false
	next.Opacity = 0.5
	next.Shortcut = "Ctrl+Alt+P"
	if _, err := s.UpdateOverlaySettings(next); err != nil {
		t.Fatal(err)
	}
	if s.Config().LogPath != "my-log" {
		t.Fatal("overlay update replaced runtime config")
	}
	if _, err := s.UpdateConfig(Config{LogPath: "new-log"}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(s.configPath)
	if err != nil {
		t.Fatal(err)
	}
	var saved Config
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	if *saved.Overlay != next || saved.LogPath != "new-log" {
		t.Fatalf("saved config = %+v", saved)
	}
	var old Config
	if err := json.Unmarshal([]byte(`{"logPath":"legacy"}`), &old); err != nil {
		t.Fatal(err)
	}
	old = normalizeConfig(old, time.Second)
	if *old.Overlay != DefaultOverlaySettings() {
		t.Fatal("legacy config lost defaults")
	}
}

func TestOverlaySettingsRejectInvalidAndUnavailableShortcut(t *testing.T) {
	for _, change := range []func(*OverlaySettings){
		func(s *OverlaySettings) { s.PanelSize = "huge" }, func(s *OverlaySettings) { s.Opacity = 0.2 },
		func(s *OverlaySettings) { s.HoverDelayMs = 1501 }, func(s *OverlaySettings) { s.Shortcut = "P" },
		func(s *OverlaySettings) { s.Shortcut = "Ctrl+Ctrl+P" },
	} {
		s := overlayTestService(t)
		invalid := s.OverlaySettings()
		change(&invalid)
		if _, err := s.UpdateOverlaySettings(invalid); err == nil {
			t.Fatalf("accepted %+v", invalid)
		}
		if s.OverlaySettings() != DefaultOverlaySettings() {
			t.Fatal("invalid update changed config")
		}
	}
	s := overlayTestService(t)
	s.overlayShortcutChanged = func(string) error { return errors.New("already in use") }
	next := s.OverlaySettings()
	next.Shortcut = "Ctrl+P"
	if _, err := s.UpdateOverlaySettings(next); err == nil {
		t.Fatal("accepted unavailable shortcut")
	}
	if s.OverlaySettings() != DefaultOverlaySettings() {
		t.Fatal("failed registration changed config")
	}
}

func TestOverlaySettingsDefaultFieldsMissingFromSavedConfig(t *testing.T) {
	var saved Config
	raw := `{"overlay":{"showDeck":false,"showOpponent":true,"panelSize":"large","opacity":0.5,"cardPreviews":true,"hoverDelayMs":100,"shortcut":"Ctrl+Alt+P"}}`
	if err := json.Unmarshal([]byte(raw), &saved); err != nil {
		t.Fatal(err)
	}
	saved = normalizeConfig(saved, time.Second)
	got := *saved.Overlay
	if !got.DraftCardBadges {
		t.Fatalf("draftCardBadges saved before it existed should default to on: %+v", got)
	}
	if !got.ShowDraft {
		t.Fatal("showDraft saved before it existed should default to on")
	}
	if got.ShowDeck || got.PanelSize != "large" || got.Shortcut != "Ctrl+Alt+P" {
		t.Fatalf("saved values lost: %+v", got)
	}
}

func TestOverlaySettingsIgnoreRemovedDraftBadgePositions(t *testing.T) {
	var settings OverlaySettings
	raw := `{"draftCardBadges":false,"draftBadgeLeft":19,"draftBadgeTop":500,"draftBadgeColumns":0,"showDeck":false}`
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		t.Fatal(err)
	}
	want := DefaultOverlaySettings()
	want.DraftCardBadges = false
	want.ShowDeck = false
	if settings != want {
		t.Fatalf("settings = %+v, want %+v", settings, want)
	}
	if err := ValidateOverlaySettings(settings); err != nil {
		t.Fatal(err)
	}
}

func TestOverlaySettingsManaDefaultsForExistingConfigs(t *testing.T) {
	var settings OverlaySettings
	if err := json.Unmarshal([]byte(`{"showDeck":false}`), &settings); err != nil {
		t.Fatal(err)
	}
	if !settings.ShowMana || settings.ShowDeck {
		t.Fatalf("migrated settings: %+v", settings)
	}
	if err := json.Unmarshal([]byte(`{"showMana":false}`), &settings); err != nil {
		t.Fatal(err)
	}
	if settings.ShowMana {
		t.Fatal("explicitly disabled mana panel was re-enabled")
	}
}
