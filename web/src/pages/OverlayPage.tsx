import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQueries, useQuery } from "@tanstack/react-query";

import { LoadingLabel } from "../components/LoadingMessage";
import { OverlayManaPanel } from "../components/OverlayManaPanel";
import { OverlayCard, OverlayCopies, OverlayEye, OverlayMenuLabel } from "../components/OverlayCard";
import { DraftCardBadges } from "../components/DraftCardBadges";
import { draftPackLeft } from "../lib/draftBadgeLayout";
import { CardStatLine, useDraftCardStats, type DraftCardStats } from "../components/CardStats";
import { api } from "../lib/api";
import { useLiveDraft } from "../lib/useLiveDraft";
import { pct } from "../lib/format";
import { DEFAULT_OVERLAY_SETTINGS, overlayStyle } from "../lib/overlaySettings";
import { useOverlayListFit } from "../lib/overlayListFit";
import { fetchCardPreview } from "../lib/cardPreviews";
import { SEVENTEEN_LANDS_FORMAT_LABELS, SEVENTEEN_LANDS_USER_GROUP_LABELS } from "../lib/seventeenLands";
import type { LiveDraft, LiveMatch } from "../lib/types";

function cardName(card: { cardId: number; cardName?: string }): string {
  return card.cardName?.trim() || `Card ${card.cardId}`;
}

function compareCardNames(
  left: { cardId: number; cardName?: string },
  right: { cardId: number; cardName?: string },
): number {
  const byName = cardName(left).localeCompare(cardName(right), undefined, { sensitivity: "base" });
  return byName || left.cardId - right.cardId;
}

function useOrderedCards<T extends { cardId: number; cardName?: string }>(cards: T[]) {
  // Reuse the deck page's batched metadata requests and the hover preview cache.
  const previews = useQueries({
    queries: cards.map((card) => ({
      queryKey: ["card-preview", card.cardId, cardName(card)],
      queryFn: () => fetchCardPreview(card.cardId, card.cardName),
      enabled: card.cardId > 0,
      staleTime: 1000 * 60 * 60 * 24,
      gcTime: 1000 * 60 * 60 * 24,
      retry: 1,
    })),
  });

  return useMemo(() => {
    const ranked = cards.map((card, index) => {
      const metadata = previews[index]?.data;
      return {
        card,
        isLand: /\bland\b/i.test(metadata?.typeLine?.split(" // ")[0] ?? ""),
        preview: metadata,
        manaValue: metadata?.manaValue ?? Number.POSITIVE_INFINITY,
      };
    });
    ranked.sort((left, right) => {
      if (left.isLand !== right.isLand) return left.isLand ? 1 : -1;
      if (!left.isLand && left.manaValue !== right.manaValue) {
        return left.manaValue - right.manaValue;
      }
      return compareCardNames(left.card, right.card);
    });
    return ranked.map(({ card, isLand, preview }) => ({ ...card, isLand, preview }));
  }, [cards, previews]);
}

type DeckMenu = {
  title: "Lands" | "Sideboard";
  count: number;
  remaining?: number;
  cards: ReactNode;
};

function OverlayMenus({ menus }: { menus: DeckMenu[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const flyoutRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  const active = menus.find(menu => menu.title === open);
  useOverlayListFit(flyoutRef, !!active, ref);

  useEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    let timer: number | undefined;
    let lastX = -1;

    const move = (x: number, y: number) => {
      window.clearTimeout(timer);
      const movingRight = x > lastX;
      lastX = x;
      const flyout = flyoutRef.current?.getBoundingClientRect();
      const contains = (r: DOMRect) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      if (flyout && contains(flyout)) return;

      // Include the deck's one-pixel border in the route to the flyout.
      const button = Array.from(bar.querySelectorAll("button")).find(button => {
        const rect = button.getBoundingClientRect();
        return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom + 1;
      });
      const next = button?.value ?? null;
      if (next === open) return;

      // Getting from Lands to the right-hand list often crosses Sideboard.
      // Keep the current menu while moving toward the list, but switch if
      // the cursor comes to rest on the other button (even without a new event).
      const crossing = flyout && bar.dataset.flyout === "right" && movingRight &&
        x < flyout.left && y >= flyout.top && y <= flyout.bottom;
      if (crossing) {
        timer = window.setTimeout(() => setOpen(next), 200);
      } else {
        setOpen(next);
      }
    };

    const onPointer = (event: Event) => {
      const point = (event as CustomEvent<{ x: number; y: number } | null>).detail;
      if (point) move(point.x * window.innerWidth, point.y * window.innerHeight);
      else move(-1, -1);
    };
    const onMouse = (event: MouseEvent) => move(event.clientX, event.clientY);
    const onLeave = (event: MouseEvent) => { if (!event.relatedTarget) move(-1, -1); };
    window.addEventListener("ponder:overlay-pointer", onPointer);
    window.addEventListener("mousemove", onMouse);
    window.addEventListener("mouseout", onLeave);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("ponder:overlay-pointer", onPointer);
      window.removeEventListener("mousemove", onMouse);
      window.removeEventListener("mouseout", onLeave);
    };
  }, [open]);

  return (
    <div className="overlay-menus" ref={ref}
      onKeyDown={event => { if (event.key === "Escape") setOpen(null); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null); }}>
      {menus.map(({ title, count, remaining }) => (
        <div className="overlay-submenu" key={title}>
          <button type="button" value={title} aria-expanded={open === title} aria-controls={open === title ? id : undefined}
            onClick={() => setOpen(open === title ? null : title)}>
            <OverlayMenuLabel title={title} total={count} remaining={remaining} />
          </button>
        </div>
      ))}
      {active && createPortal(
        <div id={id} ref={flyoutRef} className="overlay-panel overlay-submenu-flyout"
          role="region" aria-label={active.title}>
          <div className="overlay-submenu-heading">{active.title}<span>{active.count}</span></div>
          {active.cards}
        </div>, document.body,
      )}
    </div>
  );
}

function DeckPanel({ live, hoveredCard }: { live: LiveMatch; hoveredCard: string | null }) {
  const panelRef = useRef<HTMLElement>(null);
  useOverlayListFit(panelRef);
  const cards = useOrderedCards(live.deck);
  const main = cards.filter((card) => card.section === "main" && !card.isLand);
  const lands = cards.filter((card) => card.section === "main" && card.isLand);
  const sideboard = cards.filter((card) => card.section === "sideboard");
  const libraryCount = live.libraryCount;
  const hasLibraryCount = libraryCount != null;
  const game = Math.max(live.gameNumber, 1);
  const landsLeft = lands.every(card => card.remaining != null)
    ? lands.reduce((sum, card) => sum + (card.remaining ?? 0), 0)
    : undefined;

  const renderCards = (entries: typeof cards) => (
    <ul className="overlay-card-list">
      {entries.map((card) => {
        const rowId = `deck:${card.section}:${card.cardId}`;
        const side = card.section === "sideboard";
        return (
          <li className={!side && card.remaining === 0 ? "is-empty" : undefined} key={rowId} data-overlay-card={rowId}>
            <OverlayCard card={card} preview={card.preview} hovered={hoveredCard === rowId}>
              {side ? (
                <span className="overlay-card-count" aria-label={`${card.quantity} sideboard copies`}><strong>{card.quantity}</strong></span>
              ) : <OverlayCopies quantity={card.quantity} remaining={card.remaining} />}
            </OverlayCard>
          </li>
        );
      })}
    </ul>
  );

  const menus: DeckMenu[] = [];
  if (lands.length) {
    menus.push({ title: "Lands", count: lands.reduce((sum, card) => sum + card.quantity, 0), remaining: landsLeft, cards: renderCards(lands) });
  }
  if (sideboard.length) {
    menus.push({ title: "Sideboard", count: sideboard.reduce((sum, card) => sum + card.quantity, 0), cards: renderCards(sideboard) });
  }

  return (
    <aside className="overlay-panel overlay-panel-deck" ref={panelRef} aria-labelledby="overlay-deck-title">
      <header className="overlay-panel-head">
        <div className="overlay-panel-heading">
          <p className="overlay-eyebrow">
            Your library · {live.deckSource === "submitted"
              ? <>Game {game}<span className="visually-hidden"> submitted deck</span></>
              : live.deckSource === "linked" ? "Linked estimate" : "Deck unavailable"}
          </p>
          <h1 id="overlay-deck-title">{live.match.deckName?.trim() || "Current deck"}</h1>
        </div>
        <div className="overlay-total" aria-label={hasLibraryCount ? `${libraryCount} cards left in deck` : "Cards left unknown"}>
          <strong>{hasLibraryCount ? libraryCount : "—"}</strong>
          <span>left</span>
        </div>
      </header>

      {cards.length > 0 ? (
        <div className="overlay-deck-sections">
          {renderCards(main)}
          {menus.length > 0 && <OverlayMenus menus={menus} />}
        </div>
      ) : (
        <p className="overlay-empty">Waiting for the submitted decklist.</p>
      )}
    </aside>
  );
}

function OpponentPanel({ live, hoveredCard }: { live: LiveMatch; hoveredCard: string | null }) {
  const panelRef = useRef<HTMLElement>(null);
  useOverlayListFit(panelRef);
  const cards = useOrderedCards(live.opponentObservedCards);
  const observedCopies = cards.reduce((total, card) => total + card.quantity, 0);

  return (
    <aside className="overlay-panel overlay-panel-opponent" ref={panelRef} aria-labelledby="overlay-opponent-title">
      <header className="overlay-panel-head">
        <OverlayEye />
        <div className="overlay-panel-heading">
          <p className="overlay-eyebrow">Opponent · Revealed</p>
          <h2 id="overlay-opponent-title">{live.match.opponent?.trim() || "Unknown opponent"}</h2>
        </div>
        <div className="overlay-total" aria-label={`${observedCopies} opponent cards seen`}>
          <strong>{observedCopies}</strong>
          <span>seen</span>
        </div>
      </header>

      {cards.length > 0 ? (
        <ul className="overlay-card-list">
          {cards.map((card) => {
            const rowId = `opponent:${card.cardId}`;
            return (
              <li key={rowId} data-overlay-card={rowId}>
                <OverlayCard card={card} preview={card.preview} hovered={hoveredCard === rowId}>
                  <span className="overlay-card-count" aria-label={`${card.quantity} ${card.quantity === 1 ? "copy" : "copies"} seen`}>
                    <strong>{card.quantity}</strong>
                  </span>
                </OverlayCard>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="overlay-empty">No opponent cards revealed yet.</p>
      )}
    </aside>
  );
}

function draftRatingsSource(eventName: string, stats: DraftCardStats) {
  const { query } = stats;
  if (!eventName) return "Event not logged yet · no ratings";
  if (query.isPending) return <LoadingLabel>Loading 17Lands ratings…</LoadingLabel>;
  if (query.isError) return "17Lands ratings unavailable";
  const data = query.data;
  if (data.status !== "ok") return "No 17Lands ratings for this event";
  if (data.cards.length === 0) return `No 17Lands ratings for ${data.expansion} yet`;
  const format = SEVENTEEN_LANDS_FORMAT_LABELS[data.format as keyof typeof SEVENTEEN_LANDS_FORMAT_LABELS] ?? data.format;
  const group = data.userGroup ? ` · ${SEVENTEEN_LANDS_USER_GROUP_LABELS[data.userGroup].toLowerCase()}` : "";
  return `17Lands · ${data.expansion} ${format}${group}${data.stale ? " · cached" : ""}`;
}

function DraftPackPanel({ draft, hoveredCard }: { draft: LiveDraft; hoveredCard: string | null }) {
  const stats = useDraftCardStats(draft.eventName);
  const ordered = useOrderedCards(draft.pack);
  // Best GIH WR first; unrated cards keep mana-value order at the bottom.
  const cards = useMemo(() => [...ordered].sort((left, right) => {
    const leftRate = stats.byId.get(left.cardId)?.gihWinRate ?? null;
    const rightRate = stats.byId.get(right.cardId)?.gihWinRate ?? null;
    if (leftRate === rightRate) return 0;
    if (leftRate == null) return 1;
    if (rightRate == null) return -1;
    return rightRate - leftRate;
  }), [ordered, stats.byId]);

  // The list fits the pack, so hold roughly the next pack's height while
  // waiting rather than collapsing to the message between every pick.
  const [waitingRows, setWaitingRows] = useState(0);
  if (!draft.waiting && draft.pack.length - 1 !== waitingRows) {
    setWaitingRows(draft.pack.length - 1);
  }

  return (
    <aside className="overlay-panel overlay-panel-draft" aria-labelledby="overlay-draft-title">
      <header className="overlay-panel-head">
        <div className="overlay-panel-heading">
          <div className="overlay-eyebrow">{draftRatingsSource(draft.eventName, stats)}</div>
          <h1 id="overlay-draft-title">Pack {draft.packNumber} · Pick {draft.pickNumber}</h1>
        </div>
        <div className="overlay-total" aria-label={draft.waiting ? "Waiting for the next pack" : `${draft.pack.length} cards in pack`}>
          <strong>{draft.waiting ? "—" : draft.pack.length}</strong>
          <span>in pack</span>
        </div>
      </header>

      <div className="overlay-list-head">
        <span>Format avg. {stats.mean == null ? "—" : pct(stats.mean)}</span>
        <span>GIH WR</span>
      </div>
      <div className="overlay-draft-body" style={draft.waiting && waitingRows > 0
        ? { height: `calc(${waitingRows} * var(--overlay-draft-row-height) + 0.625rem)` }
        : undefined}>
        {draft.waiting ? (
          <p className="overlay-empty">Pick made. Waiting for the next pack.</p>
        ) : (
          <ul className="overlay-card-list">
            {cards.map((card, index) => {
              // A pack can hold two copies of a card, so rows key on position.
              const rowId = `draft:${index}:${card.cardId}`;
              return (
                <li key={rowId} data-overlay-card={rowId}>
                  <OverlayCard card={card} preview={card.preview} hovered={hoveredCard === rowId}>
                    <span className="overlay-card-count">
                      {stats.byId.has(card.cardId) ? <CardStatLine cardId={card.cardId} stats={stats} compact /> : "—"}
                    </span>
                  </OverlayCard>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

/** The desktop app draws its show/hide button over the first panel's header. */
function hasCornerButton() {
  return new URLSearchParams(window.location.search).has("cornerButton");
}

export function OverlayPage() {
  const cornerClass = hasCornerButton() ? " has-corner-button" : "";
  const hudRef = useRef<HTMLElement | null>(null);
  const [hoveredCard, setHoveredCard] = useState<string | null>(null);
  const settingsQuery = useQuery({
    queryKey: ["overlay-settings"],
    queryFn: api.overlaySettings,
    refetchInterval: 2000,
    refetchIntervalInBackground: true,
  });
  const settings = settingsQuery.data ?? DEFAULT_OVERLAY_SETTINGS;
  const [previewCard, setPreviewCard] = useState<string | null>(null);

  useEffect(() => {
    setPreviewCard(null);
    if (!settings.cardPreviews || !hoveredCard) return;
    const timer = window.setTimeout(() => setPreviewCard(hoveredCard), settings.hoverDelayMs);
    return () => window.clearTimeout(timer);
  }, [hoveredCard, settings.cardPreviews, settings.hoverDelayMs]);
  const activePreview = settings.cardPreviews && previewCard === hoveredCard ? previewCard : null;

  useLayoutEffect(() => {
    // Root variables also reach the portaled Lands and Sideboard flyouts.
    const root = document.documentElement;
    const values = overlayStyle(settings);
    const previous = Object.keys(values).map((key) => [key, root.style.getPropertyValue(key)]);
    for (const [key, value] of Object.entries(values)) root.style.setProperty(key, value);
    return () => {
      for (const [key, value] of previous) {
        if (value) root.style.setProperty(key, value);
        else root.style.removeProperty(key);
      }
    };
  }, [settings.panelSize, settings.opacity]);


  useEffect(() => {
    const updateHover = (event: Event) => {
      const point = (event as CustomEvent<{ x: number; y: number } | null>).detail;
      let next: string | null = null;
      if (point && hudRef.current) {
        const x = point.x * window.innerWidth;
        const y = point.y * window.innerHeight;
        // The native overlay remains click-through. Hit-test whole visible rows
        // so names, counts, and row padding all reveal the same card preview.
        // Rows share their list's clip, so walk each list's ancestors once.
        const clips = new Map<HTMLElement, DOMRect>();
        const clipFor = (list: HTMLElement) => {
          let clip = clips.get(list);
          if (clip) return clip;
          clip = list.getBoundingClientRect();
          // Lists can be clipped by their panel.
          for (let ancestor = list.parentElement; ancestor && ancestor !== hudRef.current && ancestor !== document.body; ancestor = ancestor.parentElement) {
            const bounds = ancestor.getBoundingClientRect();
            const bottom = Math.min(clip.bottom, bounds.bottom);
            clip.y = Math.max(clip.top, bounds.top);
            clip.height = Math.max(0, bottom - clip.top);
          }
          clips.set(list, clip);
          return clip;
        };
        // A portaled flyout takes precedence over anything beneath it.
        const flyout = document.querySelector<HTMLElement>(".overlay-submenu-flyout");
        const bounds = flyout?.getBoundingClientRect();
        const surface = flyout && bounds && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom
          ? flyout : hudRef.current;
        for (const row of surface.querySelectorAll<HTMLElement>("[data-overlay-card]")) {
          const list = row.parentElement;
          if (!list) continue;
          const rect = row.getBoundingClientRect();
          const clip = clipFor(list);
          if (x >= Math.max(rect.left, clip.left) && x < Math.min(rect.right, clip.right) &&
              y >= Math.max(rect.top, clip.top) && y < Math.min(rect.bottom, clip.bottom)) {
            next = row.dataset.overlayCard ?? null;
            break;
          }
        }
      }
      setHoveredCard((current) => current === next ? current : next);
    };
    window.addEventListener("ponder:overlay-pointer", updateHover);
    return () => window.removeEventListener("ponder:overlay-pointer", updateHover);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const previousTitle = document.title;
    root.classList.add("overlay-document");
    document.title = "Ponder Overlay";
    return () => {
      root.classList.remove("overlay-document");
      document.title = previousTitle;
    };
  }, []);

  const liveQuery = useQuery({
    queryKey: ["live"],
    queryFn: api.live,
    refetchInterval: (query) => (query.state.data?.live ? 2000 : 5000),
    refetchIntervalInBackground: true,
  });

  // The panel and the on-card badges are separate switches over the same draft.
  const showsDraft = settings.showDraft || settings.draftCardBadges;
  const draftQuery = useLiveDraft(showsDraft);

  // The native window is ordered out whenever Arena is not frontmost, which
  // can throttle or suspend this webview's timers; refetch on the way back in.
  // The listener needs a stable identity to be removable.
  const refetchLive = liveQuery.refetch;
  const refetchDraft = draftQuery.refetch;
  const refetchSettings = settingsQuery.refetch;
  useEffect(() => {
    const onShown = () => {
      void refetchLive();
      // refetch() ignores the query's enabled flag.
      if (showsDraft) void refetchDraft();
      void refetchSettings();
    };
    window.addEventListener("ponder:overlay-shown", onShown);
    return () => window.removeEventListener("ponder:overlay-shown", onShown);
  }, [refetchLive, refetchDraft, refetchSettings, showsDraft]);
  const live = liveQuery.data?.live ?? null;
  // A live draft is never older than the newest match start, so it wins over
  // a match row left in progress by quitting Arena mid-game.
  const draft = draftQuery.data?.draft ?? null;

  if (draft) {
    return (
      <main className={`overlay-hud${cornerClass}`} aria-label="Ponder draft overlay" ref={hudRef}
        style={settings.draftCardBadges ? { "--overlay-draft-left": draftPackLeft(draft.deckView) } as CSSProperties : undefined}>
        {settings.showDraft && <DraftPackPanel key={draft.sessionId} draft={draft} hoveredCard={activePreview} />}
        {settings.draftCardBadges && !draftQuery.isError &&
          <DraftCardBadges draft={draft} />}
      </main>
    );
  }

  if (liveQuery.isError) {
    return (
      <main className="overlay-hud overlay-hud-status" aria-live="polite">
        <p>Live game data unavailable</p>
      </main>
    );
  }
  if (!live) {
    return <main className="overlay-hud" aria-label="Ponder game overlay" />;
  }

  const showMana = settings.showMana && !(live.mana?.landsKnown && live.mana.lands === 0);

  return (
    <main className={`overlay-hud${cornerClass}${showMana ? " has-mana-panel" : ""}`} aria-label="Ponder game overlay" ref={hudRef}>
      {showMana && <OverlayManaPanel mana={live.mana} />}
      {settings.showDeck && <DeckPanel key={`${live.match.id}:${live.gameNumber}`} live={live} hoveredCard={activePreview} />}
      {settings.showOpponent && <OpponentPanel live={live} hoveredCard={activePreview} />}
    </main>
  );
}
