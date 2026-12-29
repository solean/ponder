export type OverlaySettings = {
  draftCardBadges: boolean;
  draftBadgeLeft: number;
  draftBadgeTop: number;
  draftBadgeWidth: number;
  draftBadgeHeight: number;
  draftBadgeGapX: number;
  draftBadgeGapY: number;
  draftBadgeColumns: number;
  showMana: boolean;
  showDeck: boolean;
  showOpponent: boolean;
  showDraft: boolean;
  panelSize: "compact" | "default" | "large";
  opacity: number;
  cardPreviews: boolean;
  hoverDelayMs: number;
  shortcut: string;
};

export const DEFAULT_OVERLAY_SETTINGS: OverlaySettings = {
  draftCardBadges: true,
  draftBadgeLeft: 17.1,
  draftBadgeTop: 16.1,
  draftBadgeWidth: 7.1,
  draftBadgeHeight: 17.7,
  draftBadgeGapX: 1.25,
  draftBadgeGapY: 0.9,
  draftBadgeColumns: 8,
  showMana: true,
  showDeck: true,
  showOpponent: true,
  showDraft: true,
  panelSize: "default",
  opacity: 0.9,
  cardPreviews: true,
  hoverDelayMs: 250,
  shortcut: "CmdOrCtrl+Shift+O",
};

export function overlayPanelWidth(size: OverlaySettings["panelSize"]): number {
  return { compact: 16, default: 18, large: 21 }[size];
}

/** The live overlay and the Settings sample use the same dimensions. */
export function overlayStyle(settings: OverlaySettings) {
  const size = settings.panelSize;
  return {
    "--overlay-panel-width": `${overlayPanelWidth(size)}rem`,
    "--overlay-opacity": String(settings.opacity),
    "--overlay-card-font-size": size === "large" ? "0.875rem" : size === "compact" ? "0.6875rem" : "0.8125rem",
    "--overlay-row-height": size === "large" ? "2.3rem" : size === "compact" ? "1.75rem" : "2rem",
  };
}

export function overlayShortcutLabel(shortcut: string, mac = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac")): string {
  return shortcut.split("+").map((key) => {
    if (key === "CmdOrCtrl") return mac ? "⌘" : "Ctrl";
    if (mac && key === "Shift") return "⇧";
    if (mac && key === "Alt") return "⌥";
    if (mac && key === "Ctrl") return "⌃";
    if (key === "Cmd" || key === "Super") return mac ? "⌘" : "Win";
    return key;
  }).join(mac ? "" : "+");
}
