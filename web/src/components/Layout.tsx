import { useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigationType } from "react-router-dom";

import {
  MODE_STORAGE_KEY,
  SCHEME_STORAGE_KEY,
  ThemeContext,
  applyTheme,
  readStoredModePreference,
  readStoredScheme,
  readSystemTheme,
  type ColorScheme,
  type ModePreference,
  type ThemeMode,
} from "../lib/theme";
import { APP_NAME } from "../lib/branding";
import { useArenaAccountRefresh } from "../lib/useArenaAccounts";
import { BreadcrumbProvider, Breadcrumbs } from "./Breadcrumbs";
import { CommandPalette } from "./CommandPalette";
import { ConfigResetNotice } from "./ConfigResetNotice";
import { DetailedLogsNotice } from "./DetailedLogsNotice";
import { AppErrorFallback, ErrorBoundary } from "./ErrorBoundary";
import { LiveStatus } from "./LiveStatus";
import { Plasma } from "./Plasma";
import { UpdateIndicator } from "./UpdateIndicator";
import { OrbLogo } from "./OrbLogo";

const tabs = [
  { to: "/", label: "Overview" },
  { to: "/matches", label: "Matches" },
  { to: "/decks", label: "Decks" },
  { to: "/drafts", label: "Drafts" },
  { to: "/economy", label: "Economy" },
  { to: "/settings", label: "Settings" },
];

// Temporary kill switch while investigating frontend jank from the fixed WebGL background.
const ENABLE_BACKGROUND_ANIMATION = false;
const scrollPositions = new Map<string, number>();

/* Matches is locked to the window's height; Drafts fills it but can outgrow it. */
const SHELL_LAYOUT_CLASS: Record<string, string> = {
  "/matches": " is-viewport-page",
  "/drafts": " is-fill-page",
};

export function Layout() {
  useArenaAccountRefresh();
  const location = useLocation();
  const navigationType = useNavigationType();
  // The content pane, not the document, scrolls so the titlebar and scrollbar
  // never overlap.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [modePreference, setModePreference] = useState<ModePreference>(readStoredModePreference);
  const [scheme, setScheme] = useState<ColorScheme>(readStoredScheme);
  const [systemTheme, setSystemTheme] = useState<ThemeMode>(readSystemTheme);
  const mode: ThemeMode = modePreference === "system" ? systemTheme : modePreference;
  const themeContextValue = useMemo(
    () => ({ mode, modePreference, setModePreference, scheme, setScheme }),
    [mode, modePreference, scheme],
  );

  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = (event: MediaQueryListEvent) => setSystemTheme(event.matches ? "light" : "dark");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    applyTheme(mode, scheme);
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, modePreference);
      window.localStorage.setItem(SCHEME_STORAGE_KEY, scheme);
    } catch {
      // Ignore storage failures and keep the in-memory theme.
    }
  }, [mode, modePreference, scheme]);

  // Panels animate in on first load only; later navigations render in place.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      document.documentElement.classList.add("has-entered");
    }, 800);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const scroller = scrollRef.current;
    return () => {
      if (scroller) scrollPositions.set(location.key, scroller.scrollTop);
    };
  }, [location.key]);

  // Query-only changes (filters, sorts, tabs) update the page in place, so
  // they keep the scroll position; a new pathname starts at the top.
  const previousPathnameRef = useRef(location.pathname);
  useEffect(() => {
    const samePage = previousPathnameRef.current === location.pathname;
    previousPathnameRef.current = location.pathname;
    if (navigationType === "POP") {
      scrollRef.current?.scrollTo({ top: scrollPositions.get(location.key) ?? 0, left: 0, behavior: "auto" });
    } else if (!samePage) {
      scrollRef.current?.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }
  }, [location.key, location.pathname, navigationType]);

  return (
    <ThemeContext.Provider value={themeContextValue}>
      <BreadcrumbProvider>
        {ENABLE_BACKGROUND_ANIMATION ? (
          <div className="plasma-bg" aria-hidden="true">
            <Plasma
              color="#ff8a24"
              speed={0.35}
              direction="forward"
              scale={1.4}
              opacity={0.18}
              mouseInteractive={false}
            />
          </div>
        ) : null}
        <div className="app-frame">
          <header className="titlebar">
            <div className="brand">
              <OrbLogo className="brand-logo" />
              <h1>{APP_NAME}</h1>
            </div>
            <nav className="tabs" aria-label="Primary">
              {tabs.map((tab) => (
                <NavLink
                  key={tab.to}
                  to={tab.to}
                  end={tab.to === "/"}
                  className={({ isActive }) => `tab ${isActive ? "is-active" : ""}`}
                >
                  {tab.label}
                </NavLink>
              ))}
            </nav>
            <div className="topbar-controls">
              <ErrorBoundary label="CommandPalette" fallback={() => null}>
                <CommandPalette />
              </ErrorBoundary>
              <ErrorBoundary label="UpdateIndicator" fallback={() => null}>
                <UpdateIndicator />
              </ErrorBoundary>
              <ErrorBoundary label="LiveStatus" fallback={() => null}>
                <LiveStatus />
              </ErrorBoundary>
              <ThemeToggle mode={mode} onToggle={() => setModePreference(mode === "dark" ? "light" : "dark")} />
            </div>
          </header>
          <div ref={scrollRef} className="app-scroll">
            <div className={`app-shell${SHELL_LAYOUT_CLASS[location.pathname] ?? ""}`}>
              <main id="main-content" className="content">
                <div className="page-context-bar">
                  <Breadcrumbs />
                </div>
                <ErrorBoundary label="ConfigResetNotice" fallback={() => null}>
                  <ConfigResetNotice />
                </ErrorBoundary>
                <ErrorBoundary label="DetailedLogsNotice" fallback={() => null}>
                  <DetailedLogsNotice onOverview={location.pathname === "/"} />
                </ErrorBoundary>
                <ErrorBoundary
                  key={location.pathname}
                  label="page"
                  fallback={(error, reset) => <AppErrorFallback error={error} onRetry={reset} scope="page" />}
                >
                  <Outlet />
                </ErrorBoundary>
              </main>
            </div>
          </div>
        </div>
      </BreadcrumbProvider>
    </ThemeContext.Provider>
  );
}

function ThemeToggle({ mode, onToggle }: { mode: ThemeMode; onToggle: () => void }) {
  const next = mode === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={onToggle}
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
    >
      {mode === "dark" ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />
        </svg>
      )}
    </button>
  );
}
