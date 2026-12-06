import { useId, useMemo } from "react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { ContextualLink, useBreadcrumbLabel, useBreadcrumbNavigationState } from "../components/Breadcrumbs";
import { BackLink, NotFoundState, QueryErrorState, isNotFound } from "../components/ErrorState";
import { EventLabel } from "../components/EventLabel";
import { ExternalLink } from "../components/ExternalLink";
import { LoadingMessage } from "../components/LoadingMessage";
import { DeckColorIdentity } from "../components/MatchDeckColors";
import { PageHeader } from "../components/PageHeader";
import { RARITY_ORDER, RarityDot } from "../components/RarityDot";
import { SectionTabs, sectionPanelID, sectionTabID } from "../components/SectionTabs";
import { api } from "../lib/api";
import { cardCopies, summarizeCardUsage, type CardRecord } from "../lib/cardDetail";
import { fetchCardPreview, type CardRarity } from "../lib/cardPreviews";
import {
  PRINTING_SORTS,
  formatUSD,
  isPrintingSort,
  printingPriceLines,
  printingTags,
  sortPrintings,
  summarizePrintings,
  type PrintingSort,
} from "../lib/cardPrintings";
import { formatDateTime, formatGameFormat, formatRelativeTime, pct, winRateTone } from "../lib/format";
import type { CardDeckUsage, CardDetail, CardPrinting } from "../lib/types";
import { useEventSets, type SetLookup } from "../lib/useEventSets";
import { useQueryError } from "../lib/useQueryError";
import { useRowLink } from "../lib/useRowLink";

const SMALL_SAMPLE = 5;

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : noun.endsWith("h") ? "es" : "s"}`;
}

function scryfallHref(cardName: string, cardId: number): string {
  return cardName
    ? `https://scryfall.com/search?q=${encodeURIComponent(`!"${cardName}"`)}`
    : `https://scryfall.com/search?q=${encodeURIComponent(`arenaid:${cardId}`)}`;
}

function WinRate({ wins, losses }: { wins: number; losses: number }) {
  const decided = wins + losses;
  if (decided === 0) return <span className="deck-list-muted">—</span>;
  const rate = wins / decided;
  const small = decided < SMALL_SAMPLE;
  return (
    <span
      className={`win-rate win-rate--${winRateTone(rate)}${small ? " is-small-sample" : ""}`}
      title={small ? `Small sample: only ${plural(decided, "decided match")}` : undefined}
    >
      {pct(rate)}
    </span>
  );
}

function RecordCard({ label, record, unit }: { label: string; record: CardRecord; unit: string }) {
  const tone = winRateTone(record.rate);
  return (
    <article className={`metric-card metric-card--toned metric-card--${tone}`}>
      <p>{label}</p>
      <div className="metric-value">
        {record.matches > 0 ? `${record.wins}W – ${record.losses}L` : "—"}
      </div>
      <small className="metric-sub">
        {record.rate == null ? plural(record.decks, unit) : `${pct(record.rate)} · ${plural(record.decks, unit)}`}
      </small>
    </article>
  );
}

function CardUsageRow({ deck, lookup }: { deck: CardDeckUsage; lookup: SetLookup }) {
  const href = `/decks/${deck.deckId}`;
  const state = useBreadcrumbNavigationState(href);
  const rowLink = useRowLink(href, state);
  const copies = cardCopies(deck);
  const name = deck.deckName || `Deck ${deck.deckId}`;

  return (
    <tr {...rowLink}>
      <td>
        <span className="deck-list-name">
          <ContextualLink to={href} className="text-link text-link--name">
            {deck.isDraft ? <EventLabel eventName={deck.eventName} lookup={lookup} fallback={name} /> : name}
          </ContextualLink>
          {deck.inMainboard ? null : (
            <span className="card-usage-tag" title="Never in the mainboard">
              Sideboard
            </span>
          )}
        </span>
      </td>
      <td>
        <DeckColorIdentity colors={deck.colors} known={deck.colorsKnown} />
      </td>
      {deck.isDraft ? null : <td>{formatGameFormat(deck.format)}</td>}
      <td className="deck-list-num">
        <span className={copies.cut ? "deck-list-muted" : undefined} title={copies.title}>
          {copies.label}
        </span>
        {copies.sub ? <small className="deck-list-sub">{copies.sub}</small> : null}
      </td>
      {deck.isDraft ? null : (
        <td className="deck-list-num" title="Saved versions of the list that included the card">
          {deck.versionsWithCard} / {deck.versionCount}
        </td>
      )}
      <td className="deck-list-num">
        {deck.matches > 0 ? (
          <>
            {deck.wins}–{deck.losses}
            <small className="deck-list-sub">
              {deck.matches === deck.deckMatches
                ? plural(deck.matches, "match")
                : `${deck.matches} of ${plural(deck.deckMatches, "match")}`}
            </small>
          </>
        ) : (
          <span className="deck-list-muted">—</span>
        )}
      </td>
      <td className="deck-list-num">
        <WinRate wins={deck.wins} losses={deck.losses} />
      </td>
      <td>
        {deck.lastPlayedAt ? (
          <span className="deck-list-date" title={formatDateTime(deck.lastPlayedAt)}>
            {formatRelativeTime(deck.lastPlayedAt)}
          </span>
        ) : (
          <span className="deck-list-muted">Never</span>
        )}
      </td>
    </tr>
  );
}

function CardUsageTable({
  title,
  decks,
  draft,
  lookup,
}: {
  title: string;
  decks: CardDeckUsage[];
  draft: boolean;
  lookup: SetLookup;
}) {
  if (decks.length === 0) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>{title}</h3>
        <p>{plural(decks.length, draft ? "draft" : "deck")}</p>
      </div>
      <div className="table-wrap">
        <table className="data-table deck-list-table card-usage-table">
          <thead>
            <tr>
              <th>{draft ? "Event" : "Deck"}</th>
              <th>Colors</th>
              {draft ? null : <th>Format</th>}
              <th className="deck-list-num" title="Copies in the current list">
                Copies
              </th>
              {draft ? null : (
                <th className="deck-list-num" title="Saved versions of the list that included the card">
                  Versions
                </th>
              )}
              <th className="deck-list-num" title="Matches played on a version that included the card">
                Record with it
              </th>
              <th className="deck-list-num">Win Rate</th>
              <th title="Last match on a version that included the card">Last Played</th>
            </tr>
          </thead>
          <tbody>
            {decks.map((deck) => (
              <CardUsageRow key={deck.deckId} deck={deck} lookup={lookup} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const CARD_SECTIONS = [
  { id: "decks", label: "Decks" },
  { id: "printings", label: "Printings" },
] as const;

type CardSection = (typeof CARD_SECTIONS)[number]["id"];

function PrintingTile({ printing, inYourDecks }: { printing: CardPrinting; inYourDecks: boolean }) {
  const rarity = RARITY_ORDER.includes(printing.rarity as CardRarity) ? (printing.rarity as CardRarity) : undefined;
  const tags = printingTags(printing);
  const prices = printingPriceLines(printing);
  const year = printing.releasedAt.slice(0, 4);
  return (
    <li className={`card-printing${inYourDecks ? " is-yours" : ""}`}>
      <ExternalLink className="card-printing-image" href={printing.scryfallUrl}>
        {printing.imageUrl ? (
          <img src={printing.imageUrl} alt={`${printing.name} (${printing.setName})`} loading="lazy" decoding="async" />
        ) : (
          <span className="card-detail-art-placeholder">No image</span>
        )}
      </ExternalLink>
      <div className="card-printing-body">
        <p className="card-printing-set" title={printing.setName}>
          <RarityDot rarity={rarity} />
          <span>{printing.setName}</span>
        </p>
        <p className="card-printing-meta">
          {printing.setCode.toUpperCase()} · #{printing.collectorNumber}
          {year ? ` · ${year}` : ""}
        </p>
        {inYourDecks || printing.games.includes("arena") || tags.length > 0 ? (
          <p className="card-printing-tags">
            {inYourDecks ? <span className="card-usage-tag is-accent">In your decks</span> : null}
            {printing.games.includes("arena") && !inYourDecks ? <span className="card-usage-tag">Arena</span> : null}
            {tags.map((tag) => (
              <span key={tag} className="card-usage-tag">
                {tag}
              </span>
            ))}
          </p>
        ) : null}
        {prices.length > 0 ? (
          <dl className="card-printing-prices">
            {prices.map((line) => (
              <div key={line.label}>
                <dt>{line.label}</dt>
                <dd>{line.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="card-printing-meta">No prices</p>
        )}
      </div>
    </li>
  );
}

function PrintingsSection({ cardId, deckCardIds }: { cardId: number; deckCardIds: number[] }) {
  const [searchParams, setSearchParams] = useSearchParams();
  // URL parameter changes keep the location state, which holds the breadcrumb
  // trail of the page that linked here.
  const location = useLocation();
  const requestedSort = searchParams.get("sort");
  const sort: PrintingSort = isPrintingSort(requestedSort) ? requestedSort : "newest";
  const query = useQuery({
    queryKey: ["card-printings", cardId],
    queryFn: () => api.cardPrintings(cardId),
    staleTime: 1000 * 60 * 60,
    retry: 1,
  });
  const queryError = useQueryError(query);
  const data = query.data;
  const printings = useMemo(() => sortPrintings(data?.printings ?? [], sort), [data, sort]);
  const summary = useMemo(() => summarizePrintings(data?.printings ?? []), [data]);
  const yours = useMemo(() => new Set(deckCardIds), [deckCardIds]);

  if (queryError.error) {
    return (
      <QueryErrorState
        view={queryError}
        title={isNotFound(queryError.error) ? "Scryfall has no printings of this card." : "Couldn’t load printings."}
      />
    );
  }
  if (query.isLoading || !data) return <LoadingMessage>Loading printings from Scryfall…</LoadingMessage>;

  const setSort = (next: PrintingSort) =>
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === "newest") params.delete("sort");
        else params.set("sort", next);
        return params;
      },
      { replace: true, preventScrollReset: true, state: location.state },
    );

  return (
    <div className="stack-lg">
      <section className="metrics-grid card-printings-metrics" aria-label="Printings summary">
        <article className="metric-card">
          <p>Printings</p>
          <div className="metric-value">{data.totalPrintings}</div>
          <small className="metric-sub">
            in {summary.sets} {summary.sets === 1 ? "set" : "sets"}
          </small>
        </article>
        <article className="metric-card">
          <p>Cheapest</p>
          <div className="metric-value">{summary.cheapest ? formatUSD(summary.cheapest.price) : "—"}</div>
          <small className="metric-sub">{summary.cheapest?.printing.setName ?? "no dollar prices"}</small>
        </article>
        <article className="metric-card">
          <p>Most Expensive</p>
          <div className="metric-value">{summary.priciest ? formatUSD(summary.priciest.price) : "—"}</div>
          <small className="metric-sub">{summary.priciest?.printing.setName ?? "no dollar prices"}</small>
        </article>
        <article className="metric-card">
          <p>On Arena</p>
          <div className="metric-value">{summary.onArena}</div>
          <small className="metric-sub">{summary.onArena === 1 ? "printing" : "printings"}</small>
        </article>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h3>All printings</h3>
          <label className="match-filter-field card-printings-sort">
            <span>Sort</span>
            <select className="settings-input" value={sort} onChange={(event) => setSort(event.target.value as PrintingSort)}>
              {PRINTING_SORTS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {data.truncated ? (
          <p className="deck-list-scope-note">
            Showing the newest {data.printings.length} of {data.totalPrintings} printings.
          </p>
        ) : null}
        <ul className="card-printings-grid">
          {printings.map((printing) => (
            <PrintingTile
              key={printing.scryfallId}
              printing={printing}
              inYourDecks={printing.arenaId != null && yours.has(printing.arenaId)}
            />
          ))}
        </ul>
        <p className="card-printings-source">
          Prices from Scryfall (TCGplayer, Cardmarket and Cardhoarder), updated daily
          {data.fetchedAt ? ` · fetched ${formatRelativeTime(data.fetchedAt)}` : ""}.
        </p>
      </section>
    </div>
  );
}

function DecksSection({
  data,
  label,
  previewImage,
  previewLoading,
  typeLine,
}: {
  data: CardDetail;
  label: string;
  previewImage?: string;
  previewLoading: boolean;
  typeLine?: string;
}) {
  const decks = data.decks;
  const constructed = useMemo(() => decks.filter((deck) => !deck.isDraft), [decks]);
  const drafts = useMemo(() => decks.filter((deck) => deck.isDraft), [decks]);
  const summary = useMemo(() => summarizeCardUsage(decks), [decks]);
  const { lookup } = useEventSets(drafts.map((deck) => deck.eventName));
  const printings = data.cardIds.length;

  return (
    <div className="card-detail-layout">
      <aside className="card-detail-art" aria-label="Card image">
        {previewImage ? (
          <img src={previewImage} alt={label} loading="lazy" />
        ) : (
          <div className="card-detail-art-placeholder">{previewLoading ? "Loading image…" : "No image"}</div>
        )}
        {typeLine ? <p className="card-detail-type">{typeLine}</p> : null}
        {printings > 1 ? (
          <p className="card-detail-printings" title={`Arena IDs ${data.cardIds.join(", ")}`}>
            Counts {printings} Arena printings
          </p>
        ) : null}
      </aside>
      <div className="stack-lg card-detail-main">
        <section className="metrics-grid card-detail-metrics" aria-label="Record with this card">
          <RecordCard label="Constructed with it" record={summary.constructed} unit="deck" />
          <RecordCard label="Drafts with it" record={summary.draft} unit="draft" />
        </section>
        {decks.length === 0 ? (
          <section className="panel">
            <p className="deck-list-muted">None of your saved decks include this card.</p>
          </section>
        ) : null}
        <CardUsageTable title="Constructed decks" decks={constructed} draft={false} lookup={lookup} />
        <CardUsageTable title="Drafts" decks={drafts} draft lookup={lookup} />
      </div>
    </div>
  );
}

export function CardDetailPage() {
  const params = useParams();
  const cardId = Number(params.cardId);
  const validID = Number.isInteger(cardId) && cardId > 0;
  const [searchParams, setSearchParams] = useSearchParams();
  // URL parameter changes keep the location state, which holds the breadcrumb
  // trail of the page that linked here.
  const location = useLocation();
  const tabBaseId = useId();
  const activeSection: CardSection = searchParams.get("tab") === "printings" ? "printings" : "decks";

  const query = useQuery({
    queryKey: ["card-detail", cardId],
    queryFn: () => api.cardDetail(cardId),
    enabled: validID,
  });
  const pageError = useQueryError(query);
  const data = query.data;
  const cardName = data?.cardName ?? "";
  const label = cardName || `Card ${cardId}`;

  // Same cache entry as hover previews of this card elsewhere.
  const previewQuery = useQuery({
    queryKey: ["card-preview", cardId, label],
    queryFn: () => fetchCardPreview(cardId, cardName || undefined),
    enabled: validID && query.isSuccess,
    staleTime: 1000 * 60 * 60 * 24,
    gcTime: 1000 * 60 * 60 * 24,
    retry: 1,
  });
  const preview = previewQuery.data;
  const summary = useMemo(() => summarizeCardUsage(data?.decks ?? []), [data]);

  useBreadcrumbLabel(data ? label : null);

  if (!validID || isNotFound(pageError.error)) {
    return <NotFoundState title="This card doesn't exist." backTo="/decks" backLabel="Back to decks" />;
  }
  if (pageError.error) {
    return <QueryErrorState view={pageError} size="page" actions={<BackLink to="/decks">Back to decks</BackLink>} />;
  }
  if (query.isLoading || !data) return <LoadingMessage page>Loading card…</LoadingMessage>;

  const meta = [
    summary.constructed.decks > 0 ? plural(summary.constructed.decks, "deck") : null,
    summary.draft.decks > 0 ? plural(summary.draft.decks, "draft") : null,
    summary.sideboardOnly > 0 ? `${summary.sideboardOnly} sideboard only` : null,
  ].filter(Boolean).join(" · ") || "Not in any deck";

  const selectSection = (section: CardSection) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (section === "decks") {
          next.delete("tab");
          next.delete("sort");
        } else {
          next.set("tab", section);
        }
        return next;
      },
      { preventScrollReset: true, state: location.state },
    );

  return (
    <div className="stack-lg">
      <PageHeader
        title={label}
        tabs={
          <SectionTabs
            sections={CARD_SECTIONS}
            activeSection={activeSection}
            baseId={tabBaseId}
            label="Card sections"
            onSelect={selectSection}
          />
        }
        meta={meta}
        actions={
          <ExternalLink className="control-button control-button--quiet" href={preview?.scryfallUrl || scryfallHref(cardName, cardId)}>
            Scryfall
          </ExternalLink>
        }
      />
      <div
        id={sectionPanelID(tabBaseId, activeSection)}
        role="tabpanel"
        aria-labelledby={sectionTabID(tabBaseId, activeSection)}
      >
        {activeSection === "printings" ? (
          <PrintingsSection cardId={cardId} deckCardIds={data.deckCardIds ?? []} />
        ) : (
          <DecksSection
            data={data}
            label={label}
            previewImage={preview?.imageUrl}
            previewLoading={previewQuery.isLoading}
            typeLine={preview?.typeLine}
          />
        )}
      </div>
    </div>
  );
}
