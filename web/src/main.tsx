import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";

import { App } from "./App";
import { AppErrorFallback, ErrorBoundary } from "./components/ErrorBoundary";
import { createQueryClient } from "./lib/queryClient";
import { applyStoredTheme } from "./lib/theme";

// Self-hosted fonts (bundled by Vite; no network dependency at runtime).
// Inter: body/reading. IBM Plex Mono: data, labels, numerals. Space Grotesk: display headings.
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";

import "./styles.css";

// Apply transparency before React's first overlay paint to avoid an opaque
// flash while the dedicated Wails window loads.
document.documentElement.classList.toggle("overlay-document", window.location.pathname === "/overlay");
// The startup loader renders before Layout, which otherwise owns the theme.
// The overlay keeps its own fixed dark styling.
if (window.location.pathname !== "/overlay") applyStoredTheme();
// The Wails window uses an inset unified titlebar; the web titlebar reserves
// room for the native traffic lights only there (not in a plain browser).
document.documentElement.classList.toggle(
  "is-mac-desktop",
  window.location.protocol === "wails:" && navigator.platform.startsWith("Mac"),
);

// Wails' host-side ExecJS silently queues every script until the page reports
// "wails:runtime:ready", and only the framework runtime sends that. Without it
// the overlay's native cursor feed and its refetch nudge never arrive, so hover
// previews never open. The desktop asset server owns this path; under
// `bun run dev` in a plain browser it 404s, which costs the browser nothing.
const wailsRuntime = document.createElement("script");
wailsRuntime.type = "module";
wailsRuntime.src = "/wails/runtime.js";
document.head.append(wailsRuntime);

const queryClient = createQueryClient();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary label="app" fallback={(error, reset) => <AppErrorFallback error={error} onRetry={reset} />}>
      <QueryClientProvider client={queryClient}>
        {/* Router transitions are low priority, which drops keystrokes in inputs
            whose value lives in the URL, such as the match filters. */}
        <BrowserRouter useTransitions={false}>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
