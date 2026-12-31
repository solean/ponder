import { useState } from "react";

import { CardPreviewName } from "./CardPreviewName";
import { ManaSymbol } from "./ManaSymbol";
import { curveBucketLabel, type CurveBucket, type CurveEntry, type DeckCurve as DeckCurveData } from "../lib/deckCurve";

export type DeckCurveView = "curve" | "type";

const VIEW_STORAGE_KEY = "ponder.draftDeck.view";
const COLOR_ORDER = ["W", "U", "B", "R", "G"];
const COLOR_NAMES: Record<string, string> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };

function readStoredView(): DeckCurveView {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === "type" ? "type" : "curve";
  } catch {
    return "curve";
  }
}

/** The chosen layout, remembered between visits. */
export function useDeckCurveView(): [DeckCurveView, (next: DeckCurveView) => void] {
  const [view, setView] = useState<DeckCurveView>(readStoredView);
  const chooseView = (next: DeckCurveView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Storage can be blocked; the toggle still works for this visit.
    }
  };
  return [view, chooseView];
}

function CurveIcon() {
  return (
    <svg className="mana-curve-view-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
      <path d="M3 13v-3M8 13V3M13 13V7.5" />
    </svg>
  );
}

function TypeIcon() {
  return (
    <svg className="mana-curve-view-icon" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M2.5 3h11M2.5 6h7M2.5 10h11M2.5 13h7" />
    </svg>
  );
}

export function DeckCurveViewToggle({
  view,
  onChange,
}: {
  view: DeckCurveView;
  onChange: (next: DeckCurveView) => void;
}) {
  return (
    <div className="tabs tabs--sm" role="group" aria-label="Draft deck layout">
      {(["curve", "type"] as const).map((option) => (
        <button
          key={option}
          type="button"
          className={`tab ${view === option ? "is-active" : ""}`}
          aria-pressed={view === option}
          onClick={() => onChange(option)}
        >
          {option === "curve" ? <CurveIcon /> : <TypeIcon />}
          {option === "curve" ? "Curve" : "By type"}
        </button>
      ))}
    </div>
  );
}

/**
 * The deck's headline numbers. The type counts double as the curve's legend;
 * the by-type layout prints them beside its rows instead.
 */
export function DeckCurveStats({ curve, view }: { curve: DeckCurveData; view: DeckCurveView }) {
  const otherCount = curve.total - curve.creatureCount;
  return (
    <ul className="mana-curve-stats" aria-label="Deck summary">
      {curve.averageManaValue == null ? null : (
        <li>
          <strong>{curve.averageManaValue.toFixed(1)}</strong> avg mana value
        </li>
      )}
      {curve.colorCounts.map(({ color, count }) => (
        <li key={color}>
          <span className="mana-curve-stat-color" role="img" aria-label={`${COLOR_NAMES[color]}: ${count}`}>
            <ManaSymbol token={color} />
            <strong aria-hidden="true">{count}</strong>
          </span>
        </li>
      ))}
      {view === "curve" ? (
        <>
          <li>
            <span className="mana-curve-key is-creature" aria-hidden="true" />
            <strong>{curve.creatureCount}</strong> {curve.creatureCount === 1 ? "creature" : "creatures"}
          </li>
          <li>
            <span className="mana-curve-key" aria-hidden="true" />
            <strong>{otherCount}</strong> other
          </li>
        </>
      ) : null}
    </ul>
  );
}

function CurveCardName({ card }: { card: CurveEntry }) {
  const colors = COLOR_ORDER.filter((color) => card.colors?.includes(color));
  return (
    <>
      <span
        className="mana-curve-pips"
        role="img"
        aria-label={colors.length > 0 ? colors.map((color) => COLOR_NAMES[color]).join(" and ") : "Colorless"}
      >
        {colors.length > 0
          ? colors.map((color) => <ManaSymbol key={color} token={color} />)
          : <span className="mana-curve-colorless" />}
      </span>
      <CardPreviewName
        cardId={card.cardId}
        cardName={card.name}
        inline
        label={<span className="mana-curve-card-name">{card.name}</span>}
      />
    </>
  );
}

/** The curve itself, built from the cards: one block per copy, creatures at the base. */
function CurveColumns({ buckets }: { buckets: CurveBucket[] }) {
  return (
    <div className="mana-curve-columns">
      {buckets.map((bucket) => (
        <div key={bucket.bucket} className="mana-curve-column">
          <p className="mana-curve-cost">
            <span>{curveBucketLabel(bucket.bucket)} mana</span>
            <strong>{bucket.count}</strong>
          </p>
          {bucket.count > 0 ? (
            <ul className="mana-curve-stack" aria-label={`${curveBucketLabel(bucket.bucket)} mana`}>
              {bucket.cards.flatMap((card) =>
                Array.from({ length: card.copies }, (_, copy) => (
                  <li key={`${card.cardId}-${copy}`} className={`mana-curve-block${card.creature ? " is-creature" : ""}`}>
                    <CurveCardName card={card} />
                  </li>
                )),
              )}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Creatures above everything else, both split by the same cost columns. */
function TypeRows({ curve }: { curve: DeckCurveData }) {
  const rows = [
    { label: curve.creatureCount === 1 ? "Creature" : "Creatures", creature: true, count: curve.creatureCount },
    { label: "Other spells", creature: false, count: curve.total - curve.creatureCount },
  ];
  return (
    <div className="mana-type-rows">
      <div className="mana-type-row mana-type-row--costs" aria-hidden="true">
        <span />
        {curve.buckets.map((bucket) => (
          <p key={bucket.bucket} className="mana-curve-cost">
            <span>{curveBucketLabel(bucket.bucket)} mana</span>
            <strong>{bucket.count}</strong>
          </p>
        ))}
      </div>
      {rows.filter((row) => row.count > 0).map((row) => (
        <div key={row.label} className="mana-type-row">
          <h4>
            <strong>{row.count}</strong> <span>{row.label}</span>
          </h4>
          {curve.buckets.map((bucket) => {
            const cards = bucket.cards.filter((card) => card.creature === row.creature);
            return (
              <div key={bucket.bucket} className={`mana-type-cell${cards.length === 0 ? " is-empty" : ""}`}>
                {cards.length > 0 ? (
                  <>
                    <p className="mana-type-cell-cost">{curveBucketLabel(bucket.bucket)} mana</p>
                    <ul aria-label={`${row.label}, ${curveBucketLabel(bucket.bucket)} mana`}>
                      {cards.map((card) => (
                        <li key={card.cardId}>
                          <CurveCardName card={card} />
                          {card.copies > 1 ? <span className="mana-curve-copies">×{card.copies}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Every nonland card in a deck by mana value, as a curve or as creatures over other spells. */
export function DeckCurve({ curve, view }: { curve: DeckCurveData; view: DeckCurveView }) {
  return (
    <div className="mana-curve">
      {view === "curve" ? <CurveColumns buckets={curve.buckets} /> : <TypeRows curve={curve} />}
    </div>
  );
}
