import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { api } from "../lib/api";
import {
  PAGE_ITEMS,
  actionItems,
  cardItems,
  deckItems,
  draftItems,
  isPaletteShortcut,
  matchItems,
  rankPaletteItems,
  type PaletteActionId,
  type PaletteItem,
} from "../lib/commandPalette";
import { refreshDataQueries } from "../lib/refreshData";
import { useThemeControls } from "../lib/theme";
import { useEventSets } from "../lib/useEventSets";
import { rejectionReason } from "./ErrorState";

const isMac = typeof navigator !== "undefined" && navigator.platform.startsWith("Mac");
const SHORTCUT_LABEL = isMac ? "⌘K" : "Ctrl+K";
// Shares the Overview's cache entry, so opening the palette there costs nothing.
const RECENT_MATCH_LIMIT = 500;
// Reopening the palette shouldn't refetch every list each time.
const LIST_STALE_MS = 60_000;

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
  const sections = useMemo(() => rankPaletteItems(items, query), [items, query]);
  const flat = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const loading = query.trim() !== "" && (decksQuery.isLoading || cardsQuery.isLoading || draftsQuery.isLoading || matchesQuery.isLoading);
  const active = flat[Math.min(activeIndex, flat.length - 1)] as PaletteItem | undefined;
  const optionID = (item: PaletteItem) => `${optionPrefix}-${item.id}`;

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
  }, [query]);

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

  function choose(item: PaletteItem) {
    if (pending) return;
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
      </div>
      <div id={listID} className="command-palette-list" role="listbox" aria-label="Results">
        {sections.map((section) => (
          <div key={section.id} role="group" aria-labelledby={`${listID}-${section.id}`} className="command-palette-group">
            <div id={`${listID}-${section.id}`} className="command-palette-group-label" role="presentation">
              {section.label}
            </div>
            {section.items.map((item) => {
              optionIndex += 1;
              const index = optionIndex;
              const selected = item === active;
              return (
                <div
                  key={item.id}
                  id={optionID(item)}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={pending !== null && pending !== item.action ? true : undefined}
                  className={`command-palette-option${selected ? " is-active" : ""}`}
                  // mousemove, not mouseenter, so scrolling the list under a
                  // resting pointer doesn't steal the keyboard selection.
                  onMouseMove={() => { if (activeIndex !== index) setActiveIndex(index); }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(item)}
                >
                  <span className="command-palette-option-text">
                    <span className="command-palette-option-label">{item.label}</span>
                    {item.detail ? <span className="command-palette-option-detail">{item.detail}</span> : null}
                  </span>
                  {pending && pending === item.action ? (
                    <span className="command-palette-option-hint">Working…</span>
                  ) : item.hint ? (
                    <span className={`command-palette-option-hint${item.tone ? ` is-${item.tone}` : ""}`}>{item.hint}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
        {flat.length === 0 ? (
          <p className="command-palette-empty">{loading ? "Loading…" : `No results for “${query.trim()}”`}</p>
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
            <span><kbd>Esc</kbd> Close</span>
          </>
        )}
      </div>
    </dialog>,
    document.body,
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
