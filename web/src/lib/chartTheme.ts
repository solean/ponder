import type { ColorScheme, ThemeMode } from "./theme";

/** Per-theme echarts colors, shared so every chart reads as one system. */
export type ChartThemeTokens = {
  accent: string;
  accentFaint: string;
  accentGlow: string;
  accentSoft: string;
  axisLine: string;
  /** Second series hue, chosen to separate from `accent` under CVD. */
  contrast: string;
  axisText: string;
  hoverBorder: string;
  pointBorder: string;
  promotion: string;
  promotionGlow: string;
  splitLine: string;
  tooltipBackground: string;
  tooltipBorder: string;
  tooltipText: string;
};

// Six-digit palette colors can carry an alpha byte for canvas fills and strokes.
function iconChartTheme(palette: Pick<ChartThemeTokens,
  "accent" | "contrast" | "axisText" | "tooltipBackground" | "tooltipText"
>): ChartThemeTokens {
  return {
    ...palette,
    accentFaint: palette.accent + "05",
    accentGlow: palette.accent + "33",
    accentSoft: palette.accent + "1a",
    axisLine: palette.axisText + "42",
    hoverBorder: palette.tooltipText,
    pointBorder: palette.tooltipBackground,
    promotion: palette.contrast,
    promotionGlow: palette.contrast + "5c",
    splitLine: palette.axisText + "14",
    tooltipBorder: palette.axisText + "66",
  };
}

export const CHART_THEME_TOKENS: Record<`${ColorScheme}-${ThemeMode}`, ChartThemeTokens> = {
  "ember-dark": {
    accent: "#ff8a24",
    accentFaint: "rgba(255, 138, 36, 0.02)",
    accentGlow: "rgba(255, 138, 36, 0.24)",
    accentSoft: "rgba(255, 138, 36, 0.12)",
    axisLine: "rgba(255, 145, 64, 0.16)",
    contrast: "#38bdf8",
    axisText: "#c5a086",
    hoverBorder: "#f2e6db",
    pointBorder: "rgba(24, 16, 10, 0.94)",
    promotion: "#38bdf8",
    promotionGlow: "rgba(56, 189, 248, 0.42)",
    splitLine: "rgba(255, 138, 36, 0.03)",
    tooltipBackground: "rgba(12, 8, 6, 0.97)",
    tooltipBorder: "rgba(255, 168, 90, 0.3)",
    tooltipText: "#f2e6db",
  },
  "steel-dark": {
    accent: "#8ab2dd",
    accentFaint: "rgba(138, 178, 221, 0.02)",
    accentGlow: "rgba(138, 178, 221, 0.22)",
    accentSoft: "rgba(138, 178, 221, 0.12)",
    axisLine: "rgba(150, 172, 198, 0.16)",
    contrast: "#e0a84a",
    axisText: "#a9b4c1",
    hoverBorder: "#e6eaef",
    pointBorder: "rgba(13, 17, 22, 0.94)",
    promotion: "#54b9ec",
    promotionGlow: "rgba(84, 185, 236, 0.4)",
    splitLine: "rgba(138, 178, 221, 0.03)",
    tooltipBackground: "rgba(7, 10, 14, 0.97)",
    tooltipBorder: "rgba(150, 182, 216, 0.3)",
    tooltipText: "#e6eaef",
  },
  "bamboo-dark": {
    accent: "#8fb573",
    accentFaint: "rgba(143, 181, 115, 0.02)",
    accentGlow: "rgba(143, 181, 115, 0.24)",
    accentSoft: "rgba(143, 181, 115, 0.12)",
    axisLine: "rgba(143, 181, 115, 0.16)",
    contrast: "#57a5e5",
    axisText: "#b6bda8",
    hoverBorder: "#f1e9d2",
    pointBorder: "rgba(28, 30, 27, 0.94)",
    promotion: "#57a5e5",
    promotionGlow: "rgba(87, 165, 229, 0.42)",
    splitLine: "rgba(143, 181, 115, 0.03)",
    tooltipBackground: "rgba(28, 30, 27, 0.97)",
    tooltipBorder: "rgba(163, 197, 137, 0.3)",
    tooltipText: "#f1e9d2",
  },
  "ember-light": iconChartTheme({
    accent: "#bd4b00", contrast: "#087eae", axisText: "#51463f",
    tooltipBackground: "#ffffff", tooltipText: "#211a16",
  }),
  "steel-light": {
    accent: "#3f699b",
    accentFaint: "rgba(63, 105, 155, 0.02)",
    accentGlow: "rgba(63, 105, 155, 0.15)",
    accentSoft: "rgba(63, 105, 155, 0.1)",
    axisLine: "rgba(70, 90, 115, 0.14)",
    contrast: "#b0700f",
    axisText: "#55606e",
    hoverBorder: "#f7f9fb",
    pointBorder: "rgba(238, 241, 244, 0.96)",
    promotion: "#247dab",
    promotionGlow: "rgba(36, 125, 171, 0.26)",
    splitLine: "rgba(63, 105, 155, 0.02)",
    tooltipBackground: "rgba(242, 244, 247, 0.98)",
    tooltipBorder: "rgba(70, 90, 115, 0.28)",
    tooltipText: "#171b21",
  },
  "bamboo-light": {
    ...iconChartTheme({
      accent: "#247d0a", contrast: "#1f6fb8", axisText: "#444c40",
      tooltipBackground: "#ffffff", tooltipText: "#1c221a",
    }),
    promotion: "#188a9e",
    promotionGlow: "rgba(24, 138, 158, 0.28)",
  },
  "white-dark": iconChartTheme({
    accent: "#88aaff", contrast: "#f9be72", axisText: "#c1cad9",
    tooltipBackground: "#242a36", tooltipText: "#f5f7ff",
  }),
  "white-light": iconChartTheme({
    accent: "#245cdb", contrast: "#99500c", axisText: "#414f65",
    tooltipBackground: "#ffffff", tooltipText: "#172238",
  }),
  "charcoal-dark": iconChartTheme({
    accent: "#f3f3ef", contrast: "#90bbff", axisText: "#ccccc7",
    tooltipBackground: "#232322", tooltipText: "#f6f6f3",
  }),
  "charcoal-light": iconChartTheme({
    accent: "#363635", contrast: "#235cad", axisText: "#3b3b39",
    tooltipBackground: "#ffffff", tooltipText: "#20201f",
  }),
  "lotus-dark": iconChartTheme({
    accent: "#d3abff", contrast: "#ffbf78", axisText: "#ded2ef",
    tooltipBackground: "#2c243d", tooltipText: "#f6efff",
  }),
  "lotus-light": iconChartTheme({
    accent: "#7736ac", contrast: "#9c4e00", axisText: "#493859",
    tooltipBackground: "#fffcff", tooltipText: "#281a39",
  }),
  "verdigris-dark": iconChartTheme({
    accent: "#57e0cf", contrast: "#ffb780", axisText: "#c6ddd7",
    tooltipBackground: "#193538", tooltipText: "#e9f6f1",
  }),
  "verdigris-light": iconChartTheme({
    accent: "#006c65", contrast: "#984317", axisText: "#344f4c",
    tooltipBackground: "#fffef6", tooltipText: "#142e2d",
  }),
  "gilt-dark": iconChartTheme({
    accent: "#f7cf72", contrast: "#8ac9ff", axisText: "#d1dae5",
    tooltipBackground: "#202f40", tooltipText: "#fbf5e6",
  }),
  "gilt-light": iconChartTheme({
    accent: "#825300", contrast: "#305d97", axisText: "#51432b",
    tooltipBackground: "#fff9e9", tooltipText: "#282634",
  }),
  "solarized-dark": iconChartTheme({
    accent: "#5db7ee", contrast: "#dcb049", axisText: "#b2c5c4",
    tooltipBackground: "#073642", tooltipText: "#c4d5d3",
  }),
  "solarized-light": iconChartTheme({
    accent: "#11659b", contrast: "#885900", axisText: "#39555c",
    tooltipBackground: "#fff9e9", tooltipText: "#344e55",
  }),
  "tokyo-dark": iconChartTheme({
    accent: "#7aa2f7", contrast: "#bb9af7", axisText: "#b0bce2",
    tooltipBackground: "#24283b", tooltipText: "#c0caf5",
  }),
  "tokyo-light": iconChartTheme({
    accent: "#254ca9", contrast: "#7138a3", axisText: "#404967",
    tooltipBackground: "#ecedf3", tooltipText: "#343b58",
  }),
};
