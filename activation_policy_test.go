package main

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func newTestActivationPolicy(applied *[]bool) *activationPolicyArbiter {
	return &activationPolicyArbiter{
		invoke: func(fn func()) { fn() },
		apply:  func(accessory bool) { *applied = append(*applied, accessory) },
	}
}

func TestActivationPolicyInitial(t *testing.T) {
	var applied []bool
	if got := newTestActivationPolicy(&applied).initial(false); got != application.ActivationPolicyRegular {
		t.Fatalf("manual launch policy = %v, want regular", got)
	}
	if got := newTestActivationPolicy(&applied).initial(true); got != application.ActivationPolicyAccessory {
		t.Fatalf("login launch policy = %v, want accessory", got)
	}
	if len(applied) != 0 {
		t.Fatalf("initial applied a policy natively: %v", applied)
	}
}

func TestActivationPolicySequences(t *testing.T) {
	type step struct {
		name      string
		run       func(*activationPolicyArbiter)
		accessory bool
	}
	shown := func(p *activationPolicyArbiter) { p.mainWindowShown() }
	attach := func(p *activationPolicyArbiter) { p.setOverlayAttached(true) }
	detach := func(p *activationPolicyArbiter) { p.setOverlayAttached(false) }
	hide := func(p *activationPolicyArbiter) { p.setOverlayHidden(true) }
	unhide := func(p *activationPolicyArbiter) { p.setOverlayHidden(false) }

	tests := []struct {
		name            string
		launchedAtLogin bool
		steps           []step
	}{
		{
			name:            "hidden login launch then opened from menu bar",
			launchedAtLogin: true,
			steps: []step{
				{"window shown", shown, false},
				// Closing the window again changes nothing: the Dock icon stays.
				{"shown again", shown, false},
			},
		},
		{
			name:            "window opened mid-match keeps the Dock icon after the match",
			launchedAtLogin: true,
			steps: []step{
				{"match starts", attach, true},
				// IXN-81: the overlay still needs accessory while attached.
				{"window opened from menu bar", shown, true},
				{"match ends", detach, false},
			},
		},
		{
			name: "hiding the overlay brings the Dock icon back",
			steps: []step{
				{"window shown", shown, false},
				{"match starts", attach, true},
				{"overlay hidden", hide, false},
				{"overlay shown again", unhide, true},
				{"overlay hidden again", hide, false},
				{"match ends", detach, false},
				{"next match starts still hidden", attach, false},
			},
		},
		{
			name:            "match ends while still hidden at login",
			launchedAtLogin: true,
			steps: []step{
				{"match starts", attach, true},
				{"match ends", detach, true},
				{"window opened", shown, false},
			},
		},
		{
			name:            "overlay hidden and shown again mid-match after opening the window",
			launchedAtLogin: true,
			steps: []step{
				{"match starts", attach, true},
				{"window opened", shown, true},
				{"overlay hidden (Cmd-Shift-O)", detach, false},
				{"overlay shown again", attach, true},
				{"match ends", detach, false},
			},
		},
		{
			name: "manual launch keeps IXN-81 overlay behaviour",
			steps: []step{
				{"window shown", shown, false},
				{"match starts", attach, true},
				{"match ends", detach, false},
			},
		},
		{
			name: "failed overlay attach reverts",
			steps: []step{
				{"attach", attach, true},
				{"attach rejected", detach, false},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var applied []bool
			p := newTestActivationPolicy(&applied)
			p.initial(tc.launchedAtLogin)
			for i, s := range tc.steps {
				s.run(p)
				if len(applied) != i+1 {
					t.Fatalf("%s: applied %d policies, want %d", s.name, len(applied), i+1)
				}
				if got := applied[i]; got != s.accessory {
					t.Fatalf("%s: accessory = %v, want %v", s.name, got, s.accessory)
				}
			}
		})
	}
}
