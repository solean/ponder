import { createContext, useContext } from "react";

/** Light/dark appearance, orthogonal to the color scheme. */
export type ThemeMode = "dark" | "light";
export type ModePreference = ThemeMode | "system";

/** Palette identity applied on top of the mode. */
export const COLOR_SCHEMES = ["ember", "bamboo", "steel", "white", "charcoal", "lotus", "verdigris", "gilt", "solarized", "tokyo"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

const DEFAULT_SCHEME: ColorScheme = "ember";

export const SCHEME_LABELS: Record<ColorScheme, string> = {
  ember: "Magic",
  bamboo: "Bamboo",
  steel: "Steel",
  white: "Island",
  charcoal: "Charcoal",
  lotus: "Lotus",
  verdigris: "Verdigris",
  gilt: "Gilt",
  solarized: "Solarized",
  tokyo: "Tokyo",
};

export type ThemeContextValue = {
  /** Resolved appearance actually applied to the document. */
  mode: ThemeMode;
  /** Stored appearance preference; "system" follows prefers-color-scheme. */
  modePreference: ModePreference;
  setModePreference: (preference: ModePreference) => void;
  scheme: ColorScheme;
  setScheme: (scheme: ColorScheme) => void;
};

export const ThemeContext = createContext<ThemeContextValue>({
  mode: "dark",
  modePreference: "dark",
  setModePreference: () => {},
  scheme: DEFAULT_SCHEME,
  setScheme: () => {},
});

export function useTheme(): { mode: ThemeMode; scheme: ColorScheme } {
  const { mode, scheme } = useContext(ThemeContext);
  return { mode, scheme };
}

export function useThemeControls(): ThemeContextValue {
  return useContext(ThemeContext);
}

export const MODE_STORAGE_KEY = "ponder.theme";
export const SCHEME_STORAGE_KEY = "ponder.scheme";

/** Legacy single-key value "steel" migrates to mode=dark + that scheme. */
export function readStoredModePreference(): ModePreference {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(MODE_STORAGE_KEY);
    if (stored === "light" || stored === "system") return stored;
    return "dark";
  } catch {
    return "dark";
  }
}

export function readStoredScheme(): ColorScheme {
  if (typeof window === "undefined") return DEFAULT_SCHEME;
  try {
    const stored = window.localStorage.getItem(SCHEME_STORAGE_KEY);
    if (stored === "blue") return "white";
    if ((COLOR_SCHEMES as readonly string[]).includes(stored ?? "")) {
      return stored as ColorScheme;
    }
    const legacy = window.localStorage.getItem(MODE_STORAGE_KEY);
    if (legacy === "steel") return legacy;
    return DEFAULT_SCHEME;
  } catch {
    return DEFAULT_SCHEME;
  }
}

export function readSystemTheme(): ThemeMode {
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export const THEME_COLORS: Record<ColorScheme, Record<ThemeMode, string>> = {
  ember: { dark: "#020101", light: "#fdfcfb" },
  steel: { dark: "#040608", light: "#eef0f3" },
  bamboo: { dark: "#1c1e1b", light: "#fcfdfb" },
  white: { dark: "#191e29", light: "#fafbff" },
  charcoal: { dark: "#191919", light: "#fcfcfb" },
  lotus: { dark: "#191423", light: "#f6f2fc" },
  verdigris: { dark: "#0c2023", light: "#f6f4ea" },
  gilt: { dark: "#101923", light: "#f5ebd2" },
  solarized: { dark: "#002b36", light: "#fdf6e3" },
  tokyo: { dark: "#1a1b26", light: "#e1e2e7" },
};

export function applyTheme(mode: ThemeMode, scheme: ColorScheme) {
  document.documentElement.dataset.theme = mode;
  document.documentElement.dataset.scheme = scheme;

  let metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (!metaThemeColor) {
    metaThemeColor = document.createElement("meta");
    metaThemeColor.setAttribute("name", "theme-color");
    document.head.appendChild(metaThemeColor);
  }
  metaThemeColor.setAttribute("content", THEME_COLORS[scheme][mode]);
}

/**
 * Applies the stored theme before React renders, so screens shown ahead of
 * Layout (the startup loader) already use the configured palette.
 */
export function applyStoredTheme() {
  const preference = readStoredModePreference();
  applyTheme(preference === "system" ? readSystemTheme() : preference, readStoredScheme());
}
