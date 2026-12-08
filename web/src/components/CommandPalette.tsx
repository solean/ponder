import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { api } from "../lib/api";
import { fetchCardPreview } from "../lib/cardPreviews";
import {
  PAGE_ITEMS,
  PALETTE_SCOPES,
  actionItems,
  cardItems,
  deckItems,
  draftItems,
  isPaletteShortcut,
  matchItems,
  matchRanges,
  nextPaletteScope,
  searchPalette,
  type PaletteActionId,
  type PaletteGroupId,
  type PaletteItem,
  type PaletteScope,
} from "../lib/commandPalette";
import { refreshDataQueries } from "../lib/refreshData";
import { useThemeControls } from "../lib/theme";
import { useEventSets } from "../lib/useEventSets";
import { rejectionReason } from "./ErrorState";
import { ManaSymbol } from "./ManaSymbol";
import { SetSymbol } from "./SetSymbol";

const isMac = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");
const SHORTCUT_LABEL = isMac ? "⌘K" : "Ctrl+K";
// Shares the Overview's cache entry, so opening the palette there costs nothing.
const RECENT_MATCH_LIMIT = 500;
// Reopening the palette shouldn't refetch every list each time.
const LIST_STALE_MS = 60_000;
// Same cache entries as card hovers elsewhere, so art seen once stays put.
const CARD_PREVIEW_STALE_MS = 1000 * 60 * 60 * 24;

const SCOPE_LABELS = new Map(PALETTE_SCOPES.map((scope) => [scope.id, scope.label]));

/** A result, or the "show more" row that opens a group's own scope. */
type PaletteRow =
  | { kind: "item"; id: string; item: PaletteItem }
  | { kind: "more"; id: string; group: PaletteGroupId; count: number };

const ACTION_FAILURES: Record<PaletteActionId, string> = {
  "live-start": "Couldn’t start live tracking",
  "live-stop": "Couldn’t stop live tracking",
  import: "Couldn’t import log data",
  "launch-arena": "Couldn’t open Arena",
  theme: "Couldn’t change the theme",
};

const ACTION_PENDING: Partial<Record<PaletteActionId, string>> = {
  "live-start": "Starting live tracking…",
  "live-stop": "Stopping live tracking…",
  import: "Importing log data…",
  "launch-arena": "Opening Arena…",
};

/**
 * Titlebar search button plus the ⌘K / Ctrl+K palette it opens: jump to a
 * page, deck, card, draft or recent match, or run a common action.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // Bubble phase on window, so a focused shortcut recorder that stops
    // propagation can still capture ⌘K as its own binding.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !isPaletteShortcut(event, isMac)) return;
      event.preventDefault();
      setOpen((current) => !current);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <button
        type="button"
        className="command-palette-trigger"
        onClick={() => setOpen(true)}
        aria-label={`Search and jump to (${SHORTCUT_LABEL})`}
        aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"}
        title={`Search and jump to (${SHORTCUT_LABEL})`}
      >
        <SearchIcon />
        <span className="command-palette-trigger-label">Search</span>
        <kbd>{SHORTCUT_LABEL}</kbd>
      </button>
      {open ? <PaletteDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function PaletteDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { mode, setModePreference } = useThemeControls();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropPressRef = useRef(false);
  const listID = useId();
  const optionPrefix = useId();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<PaletteScope>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [pending, setPending] = useState<PaletteActionId | null>(null);
  const [failure, setFailure] = useState<{ title: string; reason?: string } | null>(null);

  // Mounted only while open, so the lists load on first use and come from
  // the shared cache after that.
  const decksQuery = useQuery({ queryKey: ["decks"], queryFn: () => api.decks(), staleTime: LIST_STALE_MS });
  const cardsQuery = useQuery({ queryKey: ["card-index"], queryFn: api.cardIndex, staleTime: LIST_STALE_MS });
  const draftsQuery = useQuery({ queryKey: ["drafts"], queryFn: api.drafts, staleTime: LIST_STALE_MS });
  const matchesQuery = useQuery({
    queryKey: ["matches", RECENT_MATCH_LIMIT],
    queryFn: () => api.matches(RECENT_MATCH_LIMIT),
    staleTime: LIST_STALE_MS,
  });
  const statusQuery = useQuery({ queryKey: ["runtime-status"], queryFn: api.runtimeStatus });
  const arenaQuery = useQuery({ queryKey: ["arena-status"], queryFn: api.arenaStatus, staleTime: 10_000 });

  const drafts = draftsQuery.data;
  const matches = matchesQuery.data?.matches;
  const { lookup } = useEventSets([
    ...(drafts ?? []).map((draft) => draft.eventName),
    ...(matches ?? []).map((match) => match.eventName),
  ]);

  const items = useMemo(
    () => [
      ...PAGE_ITEMS,
      ...deckItems(decksQuery.data ?? []),
      ...cardItems(cardsQuery.data ?? []),
      ...draftItems(drafts ?? [], lookup),
      ...matchItems(matches ?? [], lookup),
      ...actionItems({ status: statusQuery.data, arena: arenaQuery.data, mode }),
    ],
    [decksQuery.data, cardsQuery.data, drafts, matches, lookup, statusQuery.data, arenaQuery.data, mode],
  );
  const { sections, counts } = useMemo(() => searchPalette(items, query, scope), [items, query, scope]);
  const rowsBySection = useMemo(
    () =>
      sections.map((section): PaletteRow[] => {
        const rows: PaletteRow[] = section.items.map((item) => ({ kind: "item", id: item.id, item }));
        const hidden = section.total - section.items.length;
        if (scope === "all" && hidden > 0) rows.push({ kind: "more", id: `more:${section.id}`, group: section.id, count: hidden });
        return rows;
      }),
    [sections, scope],
  );
  const flat = useMemo(() => rowsBySection.flat(), [rowsBySection]);
  const hasQuery = query.trim() !== "";
  const totalMatches = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const scopeMatches = scope === "all" ? totalMatches : counts[scope];
  const scopeAvailable = (candidate: PaletteScope) => candidate === "all" || !hasQuery || counts[candidate] > 0;
  const loading = (hasQuery || scope !== "all") && (decksQuery.isLoading || cardsQuery.isLoading || draftsQuery.isLoading || matchesQuery.isLoading);
  const active = flat[Math.min(activeIndex, flat.length - 1)] as PaletteRow | undefined;
  const optionID = (row: PaletteRow) => `${optionPrefix}-${row.id}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    return () => {
      dialog.close();
      previousFocus?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    setActiveIndex(0);
    setFailure(null);
  }, [query, scope]);

  useEffect(() => {
    if (!active) return;
    document.getElementById(optionID(active))?.scrollIntoView({ block: "nearest" });
  }, [active]);

  async function runAction(action: PaletteActionId) {
    if (action === "theme") {
      setModePreference(mode === "dark" ? "light" : "dark");
      onClose();
      return;
    }
    setPending(action);
    setFailure(null);
    try {
      if (action === "live-start") queryClient.setQueryData(["runtime-status"], await api.startLive());
      else if (action === "live-stop") queryClient.setQueryData(["runtime-status"], await api.stopLive());
      else if (action === "launch-arena") queryClient.setQueryData(["arena-status"], await api.launchArena());
      else if (action === "import") {
        await api.runImport(true);
        await refreshDataQueries(queryClient);
      }
      onClose();
    } catch (error) {
      setFailure({ title: ACTION_FAILURES[action], reason: rejectionReason(error) });
      setPending(null);
    }
  }

  function choose(row: PaletteRow) {
    if (pending) return;
    if (row.kind === "more") {
      setScope(row.group);
      return;
    }
    const { item } = row;
    if (item.to) {
      onClose();
      navigate(item.to);
    } else if (item.action) {
      void runAction(item.action);
    }
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    const count = flat.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (count === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((current) => (Math.min(current, count - 1) + step + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active) choose(active);
    } else if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // The input is the only stop in the dialog, so Tab steps through scopes.
      event.preventDefault();
      setScope((current) => nextPaletteScope(current, event.shiftKey ? -1 : 1, scopeAvailable));
    }
  }

  let optionIndex = -1;
  return createPortal(
    <dialog
      ref={dialogRef}
      className="command-palette"
      aria-label="Search and jump to"
      // Keep keys typed here away from page-level shortcuts such as the replay
      // transport; ⌘K reaches the window listener on its own to close.
      onKeyDown={(event) => {
        if (!isPaletteShortcut(event.nativeEvent, isMac)) event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        backdropPressRef.current = event.target === event.currentTarget && (
          event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom
        );
      }}
      onClick={(event) => {
        if (backdropPressRef.current && event.target === event.currentTarget) onClose();
        backdropPressRef.current = false;
      }}
    >
      <div className="command-palette-search">
        <SearchIcon />
        <input
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listID}
          aria-activedescendant={active ? optionID(active) : undefined}
          aria-autocomplete="list"
          placeholder="Search pages, decks, cards, drafts, opponents…"
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
        />
        {hasQuery ? (
          <span className="command-palette-count">
            {scopeMatches.toLocaleString()} {scopeMatches === 1 ? "result" : "results"}
          </span>
        ) : null}
      </div>
      <div className="command-palette-scopes" role="toolbar" aria-label="Narrow results">
        {PALETTE_SCOPES.map((option) => {
          const pressed = option.id === scope;
          const count = option.id === "all" ? totalMatches : counts[option.id];
          return (
            <button
              key={option.id}
              type="button"
              className="command-palette-scope"
              aria-pressed={pressed}
              disabled={!pressed && !scopeAvailable(option.id)}
              // Tab already moves between scopes; keep focus in the input.
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setScope(option.id)}
            >
              {option.label}
              {hasQuery ? <span className="command-palette-scope-count">{count.toLocaleString()}</span> : null}
            </button>
          );
        })}
      </div>
      <div id={listID} className="command-palette-list" role="listbox" aria-label="Results">
        {sections.map((section, sectionIndex) => (
          <div key={section.id} role="group" aria-labelledby={`${listID}-${section.id}`} className="command-palette-group">
            <div id={`${listID}-${section.id}`} className="command-palette-group-label" role="presentation">
              <span>{section.label}</span>
              {hasQuery || scope !== "all" ? <span className="command-palette-group-count">{section.total.toLocaleString()}</span> : null}
            </div>
            {rowsBySection[sectionIndex].map((row) => {
              optionIndex += 1;
              const index = optionIndex;
              const selected = row === active;
              const shared = {
                id: optionID(row),
                role: "option",
                "aria-selected": selected,
                // mousemove, not mouseenter, so scrolling the list under a
                // resting pointer doesn't steal the keyboard selection.
                onMouseMove: () => { if (activeIndex !== index) setActiveIndex(index); },
                onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
                onClick: () => choose(row),
              } as const;
              if (row.kind === "more") {
                return (
                  <div key={row.id} {...shared} className={`command-palette-more${selected ? " is-active" : ""}`}>
                    Show {row.count.toLocaleString()} more {(SCOPE_LABELS.get(row.group) ?? "").toLowerCase()} →
                  </div>
                );
              }
              const { item } = row;
              return (
                <div
                  key={row.id}
                  {...shared}
                  aria-disabled={pending !== null && pending !== item.action ? true : undefined}
                  className={`command-palette-option${selected ? " is-active" : ""}`}
                >
                  <PaletteThumb item={item} />
                  <span className="command-palette-option-text">
                    <span className="command-palette-option-label">
                      <Highlighted text={item.label} query={query} />
                    </span>
                    {item.detail ? <span className="command-palette-option-detail">{item.detail}</span> : null}
                  </span>
                  {pending && pending === item.action ? (
                    <span className="command-palette-option-hint">Working…</span>
                  ) : item.hint ? (
                    <span className={`command-palette-option-hint${item.tone ? ` is-${item.tone}` : ""}`}>{item.hint}</span>
                  ) : null}
                  {selected ? <kbd className="command-palette-option-enter" aria-hidden="true">↵</kbd> : null}
                </div>
              );
            })}
          </div>
        ))}
        {flat.length === 0 ? (
          <p className="command-palette-empty">
            {loading
              ? "Loading…"
              : scope === "all"
                ? `No results for “${query.trim()}”`
                : hasQuery
                  ? `No ${(SCOPE_LABELS.get(scope) ?? "").toLowerCase()} match “${query.trim()}”`
                  : `No ${(SCOPE_LABELS.get(scope) ?? "").toLowerCase()} yet`}
          </p>
        ) : null}
      </div>
      <div className="command-palette-footer" aria-live="polite">
        {failure ? (
          <span className="command-palette-error">
            {failure.title}
            {failure.reason ? `: ${failure.reason}` : ""}
          </span>
        ) : pending ? (
          <span>{ACTION_PENDING[pending]}</span>
        ) : (
          <>
            <span><kbd>↑</kbd><kbd>↓</kbd> Move</span>
            <span><kbd>↵</kbd> Open</span>
            <span><kbd>Tab</kbd> Scope</span>
            <span className="command-palette-footer-end"><kbd>Esc</kbd> Close</span>
          </>
        )}
      </div>
    </dialog>,
    document.body,
  );
}

/** The label with the query's matches marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end]) => {
    if (start > at) parts.push(<Fragment key={`t${at}`}>{text.slice(at, start)}</Fragment>);
    parts.push(<mark key={`m${start}`}>{text.slice(start, end)}</mark>);
    at = end;
  });
  if (at < text.length) parts.push(<Fragment key={`t${at}`}>{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

/**
 * Leading slot: card art for cards, mana colors for decks, the set symbol for
 * drafts, an icon for the rest.
 */
function PaletteThumb({ item }: { item: PaletteItem }) {
  if (item.group === "cards" && item.cardId != null) {
    return <CardArtThumb cardId={item.cardId} cardName={item.label} />;
  }
  if (item.group === "decks" && item.colors) {
    const colors = item.colors.length > 0 ? item.colors : ["C"];
    return (
      <span className="command-palette-thumb is-mana" aria-hidden="true">
        {colors.map((color) => <ManaSymbol key={color} token={color} />)}
      </span>
    );
  }
  if (item.group === "drafts" && item.setIcon) {
    return (
      <span className="command-palette-thumb is-set" aria-hidden="true">
        <SetSymbol iconSvgUri={item.setIcon.uri} name={item.setIcon.name} />
      </span>
    );
  }
  return (
    <span className="command-palette-thumb" aria-hidden="true">
      <GroupIcon group={item.group} />
    </span>
  );
}

/**
 * Art crop for a card row. The group icon holds the slot while the preview and
 * image load (and stays if either fails or the machine is offline), so rows
 * never shift.
 */
function CardArtThumb({ cardId, cardName }: { cardId: number; cardName: string }) {
  const previewQuery = useQuery({
    queryKey: ["card-preview", cardId, cardName.trim() || `Card ${cardId}`],
    queryFn: () => fetchCardPreview(cardId, cardName),
    staleTime: CARD_PREVIEW_STALE_MS,
    gcTime: CARD_PREVIEW_STALE_MS,
    retry: 1,
  });
  const artURL = previewQuery.data?.artCropUrl;
  const [loadedURL, setLoadedURL] = useState<string | null>(null);
  const [failedURL, setFailedURL] = useState<string | null>(null);
  const showArt = Boolean(artURL) && failedURL !== artURL;
  const loaded = showArt && loadedURL === artURL;
  const loading = previewQuery.isPending || (showArt && !loaded);
  return (
    <span className={`command-palette-thumb is-art${loading ? " is-loading" : ""}`} aria-hidden="true">
      {loaded ? null : <GroupIcon group="cards" />}
      {showArt && artURL ? (
        <img
          src={artURL}
          alt=""
          loading="lazy"
          decoding="async"
          className={loaded ? "is-loaded" : undefined}
          onLoad={() => setLoadedURL(artURL)}
          onError={() => setFailedURL(artURL)}
        />
      ) : null}
    </span>
  );
}

const GROUP_ICON_PATHS: Record<PaletteGroupId, ReactNode> = {
  pages: <><rect x="4" y="4.5" width="16" height="15" rx="2" /><path d="M4 9.5h16M9.5 9.5v10" /></>,
  actions: <path d="M13.5 3 5.5 13.5h6l-1 7.5 8-10.5h-6z" />,
  decks: <><rect x="4.5" y="7" width="12" height="14" rx="1.5" /><path d="M8 4h10.5A1.5 1.5 0 0 1 20 5.5V17" /></>,
  cards: <><rect x="6" y="3" width="12" height="18" rx="1.5" /><path d="M9 7.5h6M9 15h6" /></>,
  drafts: <><rect x="5" y="3.5" width="14" height="17" rx="1.5" /><path d="M5 8h14M5 16h14M9.5 11.5h5" /></>,
  matches: <path d="M5 19 19 5M14.5 5H19v4.5M19 19 5 5M5 9.5V5h4.5" />,
};

function GroupIcon({ group }: { group: PaletteGroupId }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="command-palette-icon">
      {GROUP_ICON_PATHS[group]}
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="command-palette-icon">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}
