const compactDateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "numeric",
  year: "2-digit",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

function parseTimestamp(ts: string): Date | null {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

export function formatDateTime(ts: string): string {
  if (!ts) return "-";
  const d = parseTimestamp(ts);
  if (!d) return ts;
  return d.toLocaleString();
}

const mediumDateTimeFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "Nov 4, 2026, 8:11 PM" in the viewer's locale. */
export function formatMediumDateTime(ts: string): string {
  if (!ts) return "-";
  const d = parseTimestamp(ts);
  if (!d) return ts;
  return mediumDateTimeFormatter.format(d);
}

const shortDateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "Nov 13, 8:37 PM"; the year is added only when it is not the current one. */
export function formatShortDateTime(ts: string): string {
  if (!ts) return "-";
  const d = parseTimestamp(ts);
  if (!d) return ts;
  if (d.getFullYear() !== new Date().getFullYear()) return mediumDateTimeFormatter.format(d);
  return shortDateTimeFormatter.format(d);
}

export function formatCompactDateTime(ts: string): string {
  if (!ts) return "-";
  const d = parseTimestamp(ts);
  if (!d) return ts;

  const parts = compactDateTimeFormatter.formatToParts(d);
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  const year = parts.find((part) => part.type === "year")?.value;
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;
  const dayPeriod = parts.find((part) => part.type === "dayPeriod")?.value;

  if (!month || !day || !year || !hour || !minute || !dayPeriod) {
    return compactDateTimeFormatter.format(d).replace(", ", " ").replace(/ (\S+)$/, "\u00A0$1");
  }

  return `${month}/${day}/${year} ${hour}:${minute}\u00A0${dayPeriod}`;
}

/** Coarse "how long ago" label: "just now", "5m ago", "3d ago", "2mo ago". */
export function formatRelativeTime(ts: string): string {
  if (!ts) return "-";
  const d = parseTimestamp(ts);
  if (!d) return ts;

  const seconds = Math.floor((Date.now() - d.getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return "-";
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${min}m ${sec}s`;
}

/**
 * Turns an Arena backend format name into what the client shows:
 * strips the best-of-three "Traditional" prefix, splits compound names, and
 * applies MTGA's Explorer → Pioneer rename (the backend still says Explorer).
 */
export function formatGameFormat(format?: string | null): string {
  const raw = format?.trim();
  if (!raw) return "-";

  const label = raw
    .replace(/^Traditional(?=[A-Z_\s-]|$)/, "")
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\bExplorer\b/g, "Pioneer");
  return label || raw;
}

export function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export type WinRateTone = "positive" | "negative" | "neutral";

/**
 * Tone for a win rate, compared against 50% at the same precision `pct` renders,
 * so a value that displays as "50.0%" is never colored.
 */
export function winRateTone(rate: number | null | undefined): WinRateTone {
  if (rate == null) return "neutral";
  const displayed = Number((rate * 100).toFixed(1));
  return displayed > 50 ? "positive" : displayed < 50 ? "negative" : "neutral";
}

/** Abbreviate a macOS home-directory prefix: /Users/name/… → ~/… */
export function shortenHomePath(path: string): string {
  // /Users/Shared is a common folder, not anyone's home.
  return path.replace(/^\/Users\/(?!Shared\/)[^/]+(?=\/)/, "~");
}

/** Human-readable byte count: 1536 → "1.5 KB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "-";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value).toString() : value.toFixed(1);
  return `${rounded} ${units[unit]}`;
}
