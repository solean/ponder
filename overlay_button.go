package main

import "github.com/solean/ponder/internal/appstate"

// overlayButtonState is everything the native show/hide button renders.
type overlayButtonState struct {
	enabled       bool // The overlay has something to show or hide.
	overlayHidden bool
	draft         bool // Sits below Arena's draft navigation.
	inHeader      bool // A panel header leaves room for it in the corner.
	tooltip       string
}

// overlayButtonClicked is assigned before the button first renders and never
// changes. hide is what the clicked button offered to do.
var overlayButtonClicked func(hide bool)

// overlayButtonStateFor mirrors the overlay page, which puts the draft panel
// or the deck panel in the top-left corner and lets a live draft win over a
// match. When that panel is turned off, the button stands alone.
func overlayButtonStateFor(settings appstate.OverlaySettings, matchLive, draftLive, hidden bool, shortcut string) overlayButtonState {
	if !overlayHasContent(settings, matchLive, draftLive) {
		return overlayButtonState{}
	}
	state := overlayButtonState{
		enabled:       true,
		overlayHidden: hidden,
		draft:         draftLive,
		inHeader:      settings.ShowDeck,
		tooltip:       "Hide overlay",
	}
	if draftLive {
		state.inHeader = settings.ShowDraft
	}
	if hidden {
		state.tooltip = "Show overlay"
	}
	if shortcut != "" {
		state.tooltip += "  " + overlayShortcutText(shortcut)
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
