package main

import "github.com/solean/ponder/internal/appstate"

// overlayButtonState is what the native show/hide button renders, besides
// whether the overlay is hidden: setNativeOverlayHidden switches that at once.
type overlayButtonState struct {
	enabled  bool   // The overlay has something to show or hide.
	draft    bool   // Sits below Arena's draft navigation.
	shortcut string // Named in the tooltip, as the platform spells it.
}

// overlayButtonClicked is assigned before the button first renders and never
// changes. hide is what the clicked button offered to do.
var overlayButtonClicked func(hide bool)

// overlayButtonStateFor mirrors the overlay page, which lets a live draft win
// over a match.
func overlayButtonStateFor(settings appstate.OverlaySettings, matchLive, draftLive bool, shortcut string) overlayButtonState {
	if !overlayHasContent(settings, matchLive, draftLive) {
		return overlayButtonState{}
	}
	state := overlayButtonState{enabled: true, draft: draftLive}
	if shortcut != "" {
		state.shortcut = overlayShortcutText(shortcut)
	}
	return state
}

// overlayPageURL tells the overlay page whether to leave room for the button.
func overlayPageURL() string {
	if overlayButtonSupported {
		return "/overlay?cornerButton=1"
	}
	return "/overlay"
}
