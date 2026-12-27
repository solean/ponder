package main

import (
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// activationPolicyInputs are the reasons Ponder may run without a Dock icon
// or Cmd-Tab entry (the macOS accessory activation policy).
type activationPolicyInputs struct {
	// hiddenAtLogin holds from a login launch with "Start hidden in the menu
	// bar" until the main window is first shown. It never comes back: closing
	// the window later keeps the Dock icon.
	hiddenAtLogin bool
	// overlayAttached holds while the game overlay is bound to Arena, which
	// needs the accessory policy to float over Arena's fullscreen Space.
	overlayAttached bool
	// overlayHidden holds once the user has hidden the overlay, which brings
	// the Dock icon back even though the overlay stays attached.
	overlayHidden bool
}

func (in activationPolicyInputs) accessory() bool {
	return in.hiddenAtLogin || (in.overlayAttached && !in.overlayHidden)
}

// activationPolicyArbiter owns the app's activation policy. Callers report
// state changes and the policy is recomputed from all inputs, so no caller
// can restore a stale policy saved by another (e.g. overlay detach putting
// back the accessory policy of a hidden login launch after the window was
// opened mid-match).
type activationPolicyArbiter struct {
	mu     sync.Mutex
	inputs activationPolicyInputs
	// invoke runs fn on the main thread; apply sets the native policy there.
	invoke func(fn func())
	apply  func(accessory bool)
}

var appActivationPolicy = &activationPolicyArbiter{
	invoke: application.InvokeSync,
	apply:  setNativeActivationPolicy,
}

// initial records whether this launch starts hidden at login and returns the
// policy Wails should apply when the app finishes launching. A login launch
// starts as an accessory so no Dock icon appears while the saved config is
// read; the ApplicationStarted handler shows the window (and with it the
// Dock icon) when the user did not ask to start hidden.
func (p *activationPolicyArbiter) initial(launchedAtLogin bool) application.ActivationPolicy {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.inputs.hiddenAtLogin = launchedAtLogin
	if p.inputs.accessory() {
		return application.ActivationPolicyAccessory
	}
	return application.ActivationPolicyRegular
}

// mainWindowShown ends the hidden login launch. Call it before showing the
// main window so the Dock icon arrives with the window.
func (p *activationPolicyArbiter) mainWindowShown() {
	p.update(func(in *activationPolicyInputs) { in.hiddenAtLogin = false })
}

// setOverlayAttached records whether the overlay is bound to Arena. Call it
// on the main thread or from any goroutine; nested main-thread dispatch runs
// inline.
func (p *activationPolicyArbiter) setOverlayAttached(attached bool) {
	p.update(func(in *activationPolicyInputs) { in.overlayAttached = attached })
}

// setOverlayHidden records whether the user has hidden the overlay. Call it
// before the overlay comes back and after it has gone.
func (p *activationPolicyArbiter) setOverlayHidden(hidden bool) {
	p.update(func(in *activationPolicyInputs) { in.overlayHidden = hidden })
}

// update changes the inputs and applies the resulting policy in one
// main-thread step, so concurrent callers cannot apply out of order.
func (p *activationPolicyArbiter) update(change func(*activationPolicyInputs)) {
	p.invoke(func() {
		p.mu.Lock()
		change(&p.inputs)
		accessory := p.inputs.accessory()
		p.mu.Unlock()
		p.apply(accessory)
	})
}
