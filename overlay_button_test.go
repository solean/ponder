package main

import (
	"testing"

	"github.com/solean/ponder/internal/appstate"
)

func TestOverlayButtonStateFor(t *testing.T) {
	all := appstate.DefaultOverlaySettings()
	noDeck := all
	noDeck.ShowDeck = false
	onlyBadges := all
	onlyBadges.ShowDraft = false
	noDraft := onlyBadges
	noDraft.DraftCardBadges = false

	tests := []struct {
		name                 string
		settings             appstate.OverlaySettings
		matchLive, draftLive bool
		want                 overlayButtonState
	}{
		{name: "nothing live", settings: all},
		{name: "match", settings: all, matchLive: true, want: overlayButtonState{enabled: true}},
		{name: "match without the deck panel", settings: noDeck, matchLive: true, want: overlayButtonState{enabled: true}},
		{name: "draft", settings: all, draftLive: true, want: overlayButtonState{enabled: true, draft: true}},
		{name: "draft wins over a stale match", settings: all, matchLive: true, draftLive: true,
			want: overlayButtonState{enabled: true, draft: true}},
		{name: "draft with only card ratings", settings: onlyBadges, draftLive: true,
			want: overlayButtonState{enabled: true, draft: true}},
		{name: "draft with nothing to show", settings: noDraft, draftLive: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := overlayButtonStateFor(tt.settings, tt.matchLive, tt.draftLive, ""); got != tt.want {
				t.Fatalf("overlayButtonStateFor() = %+v, want %+v", got, tt.want)
			}
		})
	}

	const shortcut = "CmdOrCtrl+Shift+O"
	if got, want := overlayButtonStateFor(all, true, false, shortcut).shortcut, overlayShortcutText(shortcut); got != want {
		t.Fatalf("shortcut = %q, want %q", got, want)
	}
}

func TestOverlayMenuBarStatus(t *testing.T) {
	const shortcut = "CmdOrCtrl+Shift+O"
	keys := overlayShortcutText(shortcut)
	for _, tt := range []struct {
		hidden   bool
		shortcut string
		want     string
	}{
		{shortcut: shortcut, want: "Shown in matches and drafts · " + keys},
		{hidden: true, shortcut: shortcut, want: "Hidden · " + keys},
		{want: "Shown in matches and drafts · shortcut taken"},
	} {
		if got := overlayMenuBarStatus(tt.hidden, tt.shortcut); got != tt.want {
			t.Errorf("overlayMenuBarStatus(%t, %q) = %q, want %q", tt.hidden, tt.shortcut, got, tt.want)
		}
	}
}
