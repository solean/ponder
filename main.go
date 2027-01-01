package main

import (
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"

	"github.com/solean/ponder/internal/api"
	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/version"
	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

//go:embed all:web/dist
var embeddedAssets embed.FS

// App display name — change here to rebrand. Keep web/src/lib/branding.ts in sync.
const appDisplayName = "Ponder"

func main() {
	// `Ponder --version` prints the stamped version without opening a window.
	// The bundle step uses it to check the binary against the Info.plist.
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println(version.Version)
		return
	}

	wailsLogger, logDir := setupLogging()

	assets, err := fs.Sub(embeddedAssets, "web/dist")
	if err != nil {
		log.Fatalf("prepare embedded web assets: %v", err)
	}
	// A clean checkout has only a placeholder in web/dist, so a plain `go build`
	// succeeds without a frontend. Under `wails3 dev`, Vite serves it instead.
	if _, err := fs.Stat(assets, "index.html"); err != nil && os.Getenv("FRONTEND_DEVSERVER_URL") == "" {
		log.Fatal("this build has no frontend: run `wails3 package`, or `bun run build` in web/ and build again")
	}

	// The launch-at-login agent passes a flag so the app can start in the menu
	// bar only, when the user asked for that. Manual launches always show the
	// window.
	launchedAtLogin := appstate.LaunchedAtLogin(os.Args[1:])
	// Someone who put Ponder in the Trash doesn't want it back at every login.
	// The login item stays, so it works again if they put Ponder back.
	if exe, err := os.Executable(); err == nil && launchedAtLogin && appstate.InTrash(exe) {
		log.Print("opened at login from the Trash; quitting")
		return
	}

	desktop := NewApp(assets, logDir)
	windowState := newMainWindowState()
	wailsApp := application.New(application.Options{
		Name:        appDisplayName,
		Description: "Private, local-first MTG Arena match tracking and analytics.",
		Icon:        developmentAppIcon,
		Logger:      wailsLogger,
		Assets: application.AssetOptions{
			Handler:    assetHandler(assets),
			Middleware: desktop.APIMiddleware,
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
			// A login launch starts without a Dock icon; it appears when the
			// window is shown (see appActivationPolicy).
			ActivationPolicy: appActivationPolicy.initial(launchedAtLogin),
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               "dev.ixianlabs.ponder",
			OnSecondInstanceLaunch: desktop.onSecondInstanceLaunch,
		},
		OnShutdown: func() {
			windowState.flush()
			desktop.shutdown()
		},
	})

	mainWindow := wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "main",
		Title:            appDisplayName,
		Width:            1600,
		Height:           1000,
		MinWidth:         1200,
		MinHeight:        760,
		Hidden:           true,
		BackgroundColour: application.NewRGBA(8, 12, 21, 255),
		URL:              "/",
		Mac: application.MacWindow{
			// Unified toolbar height centers the traffic lights in the web
			// titlebar on every macOS version; the titlebar's --wails-draggable
			// region moves the window.
			TitleBar: application.MacTitleBarHiddenInsetUnified,
		},
	})

	overlayWindow := wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:              "overlay",
		Title:             appDisplayName + " Overlay",
		Width:             1440,
		Height:            900,
		AlwaysOnTop:       true,
		URL:               overlayPageURL(),
		DisableResize:     true,
		Frameless:         true,
		BackgroundType:    application.BackgroundTypeTransparent,
		BackgroundColour:  application.NewRGBA(0, 0, 0, 0),
		InitialPosition:   application.WindowXY,
		Hidden:            true,
		IgnoreMouseEvents: true,
		Mac: application.MacWindow{
			Backdrop:      application.MacBackdropTransparent,
			DisableShadow: true,
			CornerType:    application.MacWindowCornerTypeSquare,
			WindowLevel:   application.MacWindowLevelScreenSaver,
			CollectionBehavior: application.MacWindowCollectionBehaviorCanJoinAllSpaces |
				application.MacWindowCollectionBehaviorFullScreenAuxiliary |
				application.MacWindowCollectionBehaviorIgnoresCycle |
				application.MacWindowCollectionBehaviorStationary,
		},
		MinimiseButtonState:   application.ButtonHidden,
		MaximiseButtonState:   application.ButtonHidden,
		CloseButtonState:      application.ButtonHidden,
		FullscreenButtonState: application.ButtonHidden,
	})
	desktop.setDesktopRuntime(wailsApp, mainWindow, overlayWindow)

	// Closing the main window keeps the log tailer running. The Dock icon or a
	// second launch restores the existing window; Cmd+Q still quits the app.
	mainWindow.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		windowState.capture(mainWindow)
		windowState.flush()
		mainWindow.Hide()
		event.Cancel()
	})
	overlayWindow.RegisterHook(events.Common.WindowClosing, func(event *application.WindowEvent) {
		desktop.setOverlayHidden(true)
		event.Cancel()
	})
	// ExecJS only queues until the page announces the Wails runtime, so the
	// overlay's cursor feed and refetch nudges depend on this firing.
	overlayWindow.RegisterHook(events.Common.WindowRuntimeReady, func(*application.WindowEvent) {
		log.Printf("overlay page runtime ready")
	})
	wailsApp.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		desktop.showMainWindow()
	})
	wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		windowState.restore(wailsApp, mainWindow)
		// A manual launch shows the window before the backend starts so the
		// loading state is visible. A login launch waits for the saved config.
		if !launchedAtLogin {
			mainWindow.Show()
		}
		desktop.startMenuBar()
		desktop.startup()
		// A login launch that is not meant to stay hidden gets its Dock icon
		// back with the window. Staying hidden keeps the accessory policy
		// until the user opens the window from the menu bar or relaunches.
		if launchedAtLogin && !desktop.startHiddenAtLogin() {
			desktop.showMainWindow()
		}
		application.InvokeSync(func() {
			menu := wailsApp.Menu.GetApplicationMenu()
			if menu == nil {
				menu = application.DefaultApplicationMenu()
			}
			overlayItem := menu.AddSubmenu("Overlay").Add(overlayMenuLabel(false))
			overlayItem.OnClick(func(*application.Context) { desktop.toggleOverlay() })
			desktop.setOverlayMenuItem(overlayItem)
			wailsApp.Menu.Set(menu)
		})
	})

	if err := wailsApp.Run(); err != nil {
		log.Fatalf("run wails app: %v", err)
	}
}

// assetHandler serves the embedded frontend. Under `wails3 dev`, which sets
// FRONTEND_DEVSERVER_URL, it defers to Wails' file server instead: in dev builds
// that proxies to Vite, so frontend edits hot-reload in the native window. Vite
// does its own SPA fallback for routes like /overlay.
func assetHandler(assets fs.FS) http.Handler {
	if os.Getenv("FRONTEND_DEVSERVER_URL") != "" {
		return application.AssetFileServerFS(assets)
	}
	return api.SPAFileServer(assets)
}
