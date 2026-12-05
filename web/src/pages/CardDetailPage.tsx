import { useMemo } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { ContextualLink, useBreadcrumbLabel, useBreadcrumbNavigationState } from "../components/Breadcrumbs";
import { BackLink, NotFoundState, QueryErrorState, isNotFound } from "../components/ErrorState";
import { EventLabel } from "../components/EventLabel";
import { ExternalLink } from "../components/ExternalLink";
import { LoadingMessage } from "../components/LoadingMessage";
import { DeckColorIdentity } from "../components/MatchDeckColors";
import { PageHeader } from "../components/PageHeader";
import { api } from "../lib/api";
import { cardCopies, summarizeCardUsage, type CardRecord } from "../lib/cardDetail";
import { fetchCardPreview } from "../lib/cardPreviews";
import { formatDateTime, formatGameFormat, formatRelativeTime, pct, winRateTone } from "../lib/format";
import type { CardDeckUsage } from "../lib/types";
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

export function CardDetailPage() {
  const params = useParams();
  const cardId = Number(params.cardId);
  const validID = Number.isInteger(cardId) && cardId > 0;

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

  const decks = useMemo(() => data?.decks ?? [], [data]);
  const constructed = useMemo(() => decks.filter((deck) => !deck.isDraft), [decks]);
  const drafts = useMemo(() => decks.filter((deck) => deck.isDraft), [decks]);
  const summary = useMemo(() => summarizeCardUsage(decks), [decks]);
  const { lookup } = useEventSets(drafts.map((deck) => deck.eventName));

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
  const printings = data.cardIds.length;

  return (
    <div className="stack-lg">
      <PageHeader
        title={label}
        meta={meta}
        actions={
          <ExternalLink className="control-button control-button--quiet" href={preview?.scryfallUrl || scryfallHref(cardName, cardId)}>
            Scryfall
          </ExternalLink>
        }
      />
      <div className="card-detail-layout">
        <aside className="card-detail-art" aria-label="Card image">
          {preview?.imageUrl ? (
            <img src={preview.imageUrl} alt={label} loading="lazy" />
          ) : (
            <div className="card-detail-art-placeholder">{previewQuery.isLoading ? "Loading image…" : "No image"}</div>
          )}
          {preview?.typeLine ? <p className="card-detail-type">{preview.typeLine}</p> : null}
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
    </div>
  );
}
