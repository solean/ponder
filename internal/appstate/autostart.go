package appstate

// LoginLaunchFlag is passed by the launch-at-login agent
// (build/darwin/LaunchAgents) so the app can tell a login launch from one the
// user started by hand.
const LoginLaunchFlag = "--launched-at-login"

// LaunchedAtLogin reports whether args (without the program name) carry the
// login launch flag.
func LaunchedAtLogin(args []string) bool {
	for _, arg := range args {
		if arg == LoginLaunchFlag {
			return true
		}
	}
	return false
}

// AutostartStatus describes whether the app is configured to launch at login.
// Enabled is true only when the system will launch the app at login.
// RequiresApproval means the user switched the login item off in System
// Settings, which only they can undo.
type AutostartStatus struct {
	Supported        bool   `json:"supported"`
	Enabled          bool   `json:"enabled"`
	RequiresApproval bool   `json:"requiresApproval,omitempty"`
	Note             string `json:"note,omitempty"`
}
