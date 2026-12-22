import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import {
  battlefieldSectionKind,
  battlefieldSectionLabel,
  battlefieldSectionOrder,
  boardZoneKind,
  boardZoneLabel,
  cardDisplayName,
  cardFallbackHref,
  groupBattlefieldCardStacks,
  replayObjectName,
  replayTargetListLabel,
  shouldRenderOnBattlefield,
  sortBattlefieldSectionObjects,
  sortReplayObjects,
  summarizeReplayZones,
  timelinePlayerLabel,
  type BattlefieldSectionKind,
  type BoardZoneKind,
  type ReplayTargetLookup,
} from "../../lib/replay";
import {
  CARD_RATIO,
  solveBoardLayout,
  solveHandLayout,
  type BoardGroup,
  type BoardLayout,
} from "../../lib/replay/boardLayout";
import { useElementSize } from "../../lib/replay/useElementSize";
import type { CardPreview } from "../../lib/cardPreviews";
import type {
  MatchCardPlay,
  MatchReplayFrame,
  MatchReplayFrameObject,
} from "../../lib/types";
import {
  ManaCostDisplay,
  MatchReplayCard,
  MatchReplayObjectCard,
  ReplayCardPreviewAnchor,
  SummoningSicknessGlyph,
} from "./CardPreviews";

function cardSizeStyle(
  height: number | undefined,
  squeeze = 0,
): CSSProperties | undefined {
  return height
    ? ({
        "--replay-card-h": `${height}px`,
        "--replay-card-w": `${(height / CARD_RATIO).toFixed(2)}px`,
        "--replay-card-squeeze": `${squeeze.toFixed(2)}px`,
      } as CSSProperties)
    : undefined;
}

function CompactBattlefieldRows<T extends { kind: BattlefieldSectionKind }>({
  side,
  sections,
  renderSection,
  emptyCreatures,
  layout,
}: {
  side: "self" | "opponent";
  sections: T[];
  renderSection: (section: T) => ReactNode;
  /** Placeholder for an empty creature row, so rows never move between steps. */
  emptyCreatures?: ReactNode;
  /** Card size for each row; the CSS has a fallback until it is measured. */
  layout?: BoardLayout | null;
}) {
  const creatures = sections.find((section) => section.kind === "creatures");
  const lands = sections.find((section) => section.kind === "lands");
  const utilitySections = sections.filter(
    (section) => section.kind !== "creatures" && section.kind !== "lands",
  );

  const creatureRow =
    creatures || emptyCreatures ? (
      <div
        className="match-replay-battlefield-row is-creature-row"
        style={cardSizeStyle(layout?.creatureHeight)}
      >
        {creatures ? renderSection(creatures) : emptyCreatures}
      </div>
    ) : null;
  const backlineRow =
    lands || utilitySections.length > 0 ? (
      <div
        className={`match-replay-battlefield-row is-backline-row ${
          layout?.splitBackline ? "is-split" : ""
        }`}
        style={cardSizeStyle(layout?.landHeight, layout?.landSqueeze)}
      >
        {lands ? renderSection(lands) : null}
        {utilitySections.length > 0 ? (
          <div
            className="match-replay-utility-groups"
            role="group"
            aria-label={`${timelinePlayerLabel(side)} utility permanents`}
            style={cardSizeStyle(layout?.utilityHeight, layout?.utilitySqueeze)}
          >
            {utilitySections.map(renderSection)}
          </div>
        ) : null}
      </div>
    ) : null;

  return side === "opponent" ? (
    <>
      {backlineRow}
      {creatureRow}
    </>
  ) : (
    <>
      {creatureRow}
      {backlineRow}
    </>
  );
}

export function MatchReplayFrameBattlefield({
  side,
  objects,
  previewByCardID,
  highlightedInstanceIDs,
  onRegisterCardShell,
  connectionHighlightedInstanceIDs,
  connectionInteractiveInstanceIDs,
  onConnectionFocusChange,
  linkedExileObjectsByParentId,
  relationshipLabelsByObjectId,
  targetedInstanceIDs,
}: {
  side: "self" | "opponent";
  objects: MatchReplayFrameObject[];
  previewByCardID: Map<number, CardPreview | null>;
  highlightedInstanceIDs: Set<number>;
  onRegisterCardShell?: (
    instanceId: number,
    element: HTMLDivElement | null,
  ) => void;
  connectionHighlightedInstanceIDs?: Set<number>;
  connectionInteractiveInstanceIDs?: Set<number>;
  onConnectionFocusChange?: (instanceId: number | null) => void;
  linkedExileObjectsByParentId?: Map<number, MatchReplayFrameObject[]>;
  relationshipLabelsByObjectId?: Map<number, string[]>;
  /** Permanents a spell or ability on the stack is targeting right now. */
  targetedInstanceIDs?: Set<number>;
}) {
  const sideObjects = useMemo(
    () => objects.filter((object) => object.playerSide === side),
    [objects, side],
  );
  const battlefieldObjects = useMemo(
    () =>
      sideObjects
        .filter((object) => boardZoneKind(object.zoneType) === "battlefield")
        .sort(sortReplayObjects),
    [sideObjects],
  );
  const battlefieldSections = useMemo(() => {
    const sectionOrder = battlefieldSectionOrder(side);
    const grouped = new Map<BattlefieldSectionKind, MatchReplayFrameObject[]>();
    for (const kind of sectionOrder) {
      grouped.set(kind, []);
    }

    for (const object of battlefieldObjects) {
      const preview = previewByCardID.get(object.cardId) ?? null;
      grouped.get(battlefieldSectionKind(preview, object))?.push(object);
    }

    return sectionOrder
      .map((kind) => ({
        kind,
        label: battlefieldSectionLabel(kind),
        objects: sortBattlefieldSectionObjects(
          kind,
          grouped.get(kind) ?? [],
          previewByCardID,
        ),
      }))
      .filter((section) => section.objects.length > 0);
  }, [battlefieldObjects, previewByCardID, side]);

  const rowsRef = useRef<HTMLDivElement | null>(null);
  const size = useElementSize(rowsRef);
  const layout = useMemo(() => {
    if (!size) return null;
    const groups = battlefieldSections.map((section) => ({
      kind: section.kind,
      group: boardGroup(section, previewByCardID, linkedExileObjectsByParentId),
    }));
    return solveBoardLayout({
      ...size,
      creatures: groups.find(({ kind }) => kind === "creatures")?.group ?? null,
      lands: groups.find(({ kind }) => kind === "lands")?.group ?? null,
      utility: groups
        .filter(({ kind }) => kind !== "creatures" && kind !== "lands")
        .map(({ group }) => group),
    });
  }, [size, battlefieldSections, previewByCardID, linkedExileObjectsByParentId]);

  return (
    <section
      className={`match-replay-lane is-${side}`}
      aria-label={`${timelinePlayerLabel(side)} battlefield`}
    >
      <div className="match-replay-zone-groups" ref={rowsRef}>
      <CompactBattlefieldRows
        side={side}
        sections={battlefieldSections}
        layout={layout}
        emptyCreatures={
          <section
            className="match-replay-zone-group is-creatures is-empty"
            aria-label={`${timelinePlayerLabel(side)} creatures`}
          >
            <div className="match-replay-zone-group-head">
              <p className="match-replay-zone-group-title">Creatures</p>
              <p className="match-replay-zone-group-count">0</p>
            </div>
            <div className="match-replay-card-row is-sectioned">
              <span className="match-replay-empty-slot" aria-hidden="true" />
            </div>
          </section>
        }
        renderSection={(section) => {
          const summoningSickCount = section.objects.filter(
            (object) => object.hasSummoningSickness,
          ).length;
          const untappedCount =
            section.kind === "lands"
              ? section.objects.filter((object) => !object.isTapped).length
              : 0;

          return (
            <section
              key={section.kind}
              className={`match-replay-zone-group is-${section.kind}`}
              aria-label={`${timelinePlayerLabel(side)} ${section.label.toLowerCase()}`}
            >
              <div className="match-replay-zone-group-head">
                <p
                  className="match-replay-zone-group-title"
                  title={section.label}
                >
                  {boardSectionHeading(section.kind, section.label)}
                </p>
                <p className="match-replay-zone-group-count">
                  {section.objects.length}
                </p>
                {section.kind === "lands" ? (
                  <p className="match-replay-zone-group-note">
                    <span>{untappedCount} untapped</span>
                  </p>
                ) : null}
                {summoningSickCount > 0 ? (
                  <span
                    className="match-replay-zone-group-summoning-sick"
                    title={
                      summoningSickCount === section.objects.length
                        ? "All summoning sick"
                        : `${summoningSickCount} summoning sick`
                    }
                    aria-label={
                      summoningSickCount === section.objects.length
                        ? "All summoning sick"
                        : `${summoningSickCount} summoning sick`
                    }
                  >
                    <SummoningSicknessGlyph />
                    {summoningSickCount}
                  </span>
                ) : null}
              </div>
              {section.kind === "lands" ||
              section.kind === "artifacts_enchantments" ? (
                <MatchReplayCardStackRow
                  objects={section.objects}
                  previewByCardID={previewByCardID}
                  highlightedInstanceIDs={highlightedInstanceIDs}
                  onRegisterCardShell={onRegisterCardShell}
                  connectionHighlightedInstanceIDs={
                    connectionHighlightedInstanceIDs
                  }
                  connectionInteractiveInstanceIDs={
                    connectionInteractiveInstanceIDs
                  }
                  onConnectionFocusChange={onConnectionFocusChange}
                  linkedExileObjectsByParentId={linkedExileObjectsByParentId}
                  relationshipLabelsByObjectId={relationshipLabelsByObjectId}
                  targetedInstanceIDs={targetedInstanceIDs}
                  stackEligible={
                    // Lands stack whenever identical; other permanents only
                    // consolidate duplicate tokens (e.g. a row of Mutagens).
                    section.kind === "lands" ? undefined : stackTokensOnly
                  }
                />
              ) : (
                <div className="match-replay-card-row is-sectioned">
                  {section.objects.map((object) => (
                    <MatchReplayObjectCard
                      key={object.instanceId}
                      object={object}
                      preview={previewByCardID.get(object.cardId) ?? null}
                      previewByCardID={previewByCardID}
                      active={highlightedInstanceIDs.has(object.instanceId)}
                      targeted={targetedInstanceIDs?.has(object.instanceId) ?? false}
                      shellRef={
                        onRegisterCardShell
                          ? (element) =>
                              onRegisterCardShell(object.instanceId, element)
                          : undefined
                      }
                      connectionHighlighted={
                        connectionHighlightedInstanceIDs?.has(
                          object.instanceId,
                        ) ?? false
                      }
                      onConnectionFocusChange={
                        connectionInteractiveInstanceIDs?.has(
                          object.instanceId,
                        )
                          ? onConnectionFocusChange
                          : undefined
                      }
                      linkedExileObjects={
                        linkedExileObjectsByParentId?.get(
                          object.instanceId,
                        ) ?? []
                      }
                      relationshipLabels={
                        relationshipLabelsByObjectId?.get(
                          object.instanceId,
                        ) ?? []
                      }
                    />
                  ))}
                </div>
              )}
            </section>
          );
        }}
      />
      </div>
    </section>
  );
}

const stackTokensOnly = (object: MatchReplayFrameObject) => object.isToken;

/* Group headings sit over a card or two, so the long ones are shortened; the
   full name stays in the tooltip and the group's label. */
function boardSectionHeading(kind: BattlefieldSectionKind, label: string) {
  switch (kind) {
    case "artifacts_enchantments":
      return "Art · Ench";
    case "planeswalkers":
      return "Walkers";
    case "other":
      return "Other";
    default:
      return label;
  }
}

// Follow the board CSS: each card under the top of a pile shows 3px, and a
// heading runs about 6.6px a character plus the summoning-sick chip.
const PILE_PEEK_PX = 3;
const HEADING_CHAR_PX = 6.6;
const SICK_CHIP_PX = 34;

/** What a section needs across, for sizing its row. */
function boardGroup(
  section: {
    kind: BattlefieldSectionKind;
    label: string;
    objects: MatchReplayFrameObject[];
  },
  previewByCardID: Map<number, CardPreview | null>,
  linkedExileObjectsByParentId?: Map<number, MatchReplayFrameObject[]>,
): BoardGroup {
  const piles =
    section.kind === "lands" || section.kind === "artifacts_enchantments"
      ? groupBattlefieldCardStacks(
          section.objects,
          previewByCardID,
          (object) =>
            (linkedExileObjectsByParentId?.get(object.instanceId) ?? [])
              .length === 0 &&
            (section.kind === "lands" || stackTokensOnly(object)),
        ).map((stack) => stack.objects)
      : section.objects.map((object) => [object]);
  const heading = `${boardSectionHeading(section.kind, section.label)} ${section.objects.length}`;
  return {
    piles: piles.map((pile) => ({
      units: pile[0].isTapped ? CARD_RATIO : 1,
      px: (pile.length - 1) * PILE_PEEK_PX,
    })),
    headingPx:
      heading.length * HEADING_CHAR_PX +
      (section.objects.some((object) => object.hasSummoningSickness)
        ? SICK_CHIP_PX
        : 0),
  };
}

function MatchReplayCardStackRow({
  objects,
  previewByCardID,
  highlightedInstanceIDs,
  onRegisterCardShell,
  connectionHighlightedInstanceIDs,
  connectionInteractiveInstanceIDs,
  onConnectionFocusChange,
  linkedExileObjectsByParentId,
  relationshipLabelsByObjectId,
  targetedInstanceIDs,
  stackEligible,
}: {
  objects: MatchReplayFrameObject[];
  previewByCardID: Map<number, CardPreview | null>;
  highlightedInstanceIDs: Set<number>;
  onRegisterCardShell?: (
    instanceId: number,
    element: HTMLDivElement | null,
  ) => void;
  connectionHighlightedInstanceIDs?: Set<number>;
  connectionInteractiveInstanceIDs?: Set<number>;
  onConnectionFocusChange?: (instanceId: number | null) => void;
  linkedExileObjectsByParentId?: Map<number, MatchReplayFrameObject[]>;
  relationshipLabelsByObjectId?: Map<number, string[]>;
  targetedInstanceIDs?: Set<number>;
  stackEligible?: (object: MatchReplayFrameObject) => boolean;
}) {
  const stacks = useMemo(
    () =>
      groupBattlefieldCardStacks(
        objects,
        previewByCardID,
        (object) =>
          (linkedExileObjectsByParentId?.get(object.instanceId) ?? [])
            .length === 0 &&
          (stackEligible?.(object) ?? true),
      ),
    [objects, previewByCardID, linkedExileObjectsByParentId, stackEligible],
  );

  const renderObjectCard = (object: MatchReplayFrameObject) => (
    <MatchReplayObjectCard
      key={object.instanceId}
      object={object}
      preview={previewByCardID.get(object.cardId) ?? null}
      previewByCardID={previewByCardID}
      active={highlightedInstanceIDs.has(object.instanceId)}
      targeted={targetedInstanceIDs?.has(object.instanceId) ?? false}
      shellRef={
        onRegisterCardShell
          ? (element) => onRegisterCardShell(object.instanceId, element)
          : undefined
      }
      connectionHighlighted={
        connectionHighlightedInstanceIDs?.has(object.instanceId) ?? false
      }
      onConnectionFocusChange={
        connectionInteractiveInstanceIDs?.has(object.instanceId)
          ? onConnectionFocusChange
          : undefined
      }
      linkedExileObjects={
        linkedExileObjectsByParentId?.get(object.instanceId) ?? []
      }
      relationshipLabels={
        relationshipLabelsByObjectId?.get(object.instanceId) ?? []
      }
    />
  );

  return (
    <div className="match-replay-card-row is-sectioned is-lands">
      {stacks.map((stack) => {
        if (stack.objects.length === 1) {
          return renderObjectCard(stack.objects[0]);
        }

        // Cards involved in the current step (or a hovered connection) move to
        // the front of the pile so their highlight stays visible.
        const isFront = (object: MatchReplayFrameObject) =>
          highlightedInstanceIDs.has(object.instanceId) ||
          (targetedInstanceIDs?.has(object.instanceId) ?? false) ||
          (connectionHighlightedInstanceIDs?.has(object.instanceId) ?? false);
        const ordered = [...stack.objects].sort(
          (a, b) => Number(isFront(b)) - Number(isFront(a)),
        );
        const front = ordered[0];
        const frontName = replayObjectName(
          front,
          previewByCardID.get(front.cardId) ?? null,
        );

        return (
          <div
            key={stack.key}
            className={`match-replay-land-stack ${front.isTapped ? "is-tapped" : ""}`}
            style={{ "--land-stack-size": ordered.length } as CSSProperties}
            role="group"
            aria-label={`${frontName} ×${ordered.length}${front.isTapped ? " tapped" : ""}`}
          >
            {ordered.map((object, index) => (
              <div
                key={object.instanceId}
                className="match-replay-land-stack-item"
                style={{ "--land-stack-index": index } as CSSProperties}
              >
                {renderObjectCard(object)}
              </div>
            ))}
            <span className="match-replay-land-stack-count" aria-hidden="true">
              ×{ordered.length}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function MatchReplayHand({
  objects,
  previewByCardID,
  highlightedInstanceIDs,
}: {
  objects: MatchReplayFrameObject[];
  previewByCardID: Map<number, CardPreview | null>;
  highlightedInstanceIDs: Set<number>;
}) {
  const handObjects = useMemo(
    () =>
      objects
        .filter(
          (object) =>
            object.playerSide === "self" &&
            boardZoneKind(object.zoneType) === "hand",
        )
        .sort(sortReplayObjects),
    [objects],
  );

  const cardsRef = useRef<HTMLDivElement | null>(null);
  const size = useElementSize(cardsRef);
  const layout = useMemo(
    () => (size ? solveHandLayout({ ...size, count: handObjects.length }) : null),
    [size, handObjects.length],
  );
  const cardWidth = layout ? layout.cardHeight / CARD_RATIO : 0;

  return (
    <section
      className="match-replay-hand-panel"
      aria-label={`Your hand, ${handObjects.length} card${handObjects.length === 1 ? "" : "s"}`}
    >
      <div className="match-replay-hand-panel-head">
        <p className="match-replay-hand-panel-title">Your hand</p>
        <p className="match-replay-hand-panel-count">{handObjects.length}</p>
      </div>
      <div
        ref={cardsRef}
        className="match-replay-hand-panel-cards"
        aria-label="Current hand"
        style={
          layout
            ? ({
                ...cardSizeStyle(layout.cardHeight),
                "--replay-hand-columns": layout.columns,
                "--replay-hand-step": `${(layout.visible === 1 ? cardWidth + 8 : cardWidth * layout.visible).toFixed(2)}px`,
              } as CSSProperties)
            : undefined
        }
      >
        {handObjects.length === 0 ? (
          <p className="match-replay-hand-panel-empty">No cards in hand</p>
        ) : (
          handObjects.map((object) => (
            <MatchReplayObjectCard
              key={object.instanceId}
              object={object}
              preview={previewByCardID.get(object.cardId) ?? null}
              active={highlightedInstanceIDs.has(object.instanceId)}
              size="hand"
            />
          ))
        )}
      </div>
    </section>
  );
}

export function MatchReplayStack({
  frame,
  targetsBySourceId,
  previewByCardID,
  highlightedInstanceIDs,
  onRegisterCardShell,
  connectionHighlightedInstanceIDs,
  connectionInteractiveInstanceIDs,
  onConnectionFocusChange,
}: {
  frame: MatchReplayFrame;
  targetsBySourceId: ReplayTargetLookup;
  previewByCardID: Map<number, CardPreview | null>;
  highlightedInstanceIDs: Set<number>;
  onRegisterCardShell?: (
    instanceId: number,
    element: HTMLDivElement | null,
  ) => void;
  connectionHighlightedInstanceIDs?: Set<number>;
  connectionInteractiveInstanceIDs?: Set<number>;
  onConnectionFocusChange?: (instanceId: number | null) => void;
}) {
  // Stack zone positions count down from the top: position 1 is the spell
  // that resolves next, so ascending order is already top-first.
  const stackObjects = useMemo(
    () =>
      [...(frame.objects ?? [])]
        .filter((object) => boardZoneKind(object.zoneType) === "stack")
        .sort(sortReplayObjects),
    [frame],
  );

  if (stackObjects.length === 0) {
    return null;
  }

  return (
    <section className="match-replay-stackstrip" aria-label="Current stack">
      <p className="match-replay-stackstrip-label">
        Stack
        {stackObjects.length > 1 ? ` · ${stackObjects.length}` : ""}
      </p>
      <ol
        className="match-replay-stack-tickets"
        aria-label="Current stack ordered top to bottom"
      >
        {stackObjects.map((object, index) => {
          const preview = previewByCardID.get(object.cardId) ?? null;
          const card = { cardId: object.cardId, cardName: object.cardName };
          const name = preview?.name ?? cardDisplayName(card);
          const isTop = index === 0;
          const manaCost = preview?.manaCost?.trim() ?? "";
          const targets = targetsBySourceId.get(object.instanceId) ?? [];
          const targetLabel = replayTargetListLabel(targets);
          const connectionFocusable =
            connectionInteractiveInstanceIDs?.has(object.instanceId) &&
            onConnectionFocusChange;

          return (
            <li
              className={`match-replay-stack-ticket is-${object.playerSide} ${isTop ? "is-top" : ""} ${
                highlightedInstanceIDs.has(object.instanceId) ? "is-active" : ""
              } ${
                connectionHighlightedInstanceIDs?.has(object.instanceId)
                  ? "is-connection-highlighted"
                  : ""
              }`}
              style={{ "--stack-depth": index } as CSSProperties}
              key={object.instanceId}
              onMouseEnter={
                connectionFocusable
                  ? () => onConnectionFocusChange(object.instanceId)
                  : undefined
              }
              onMouseLeave={
                connectionFocusable
                  ? () => onConnectionFocusChange(null)
                  : undefined
              }
              onFocus={
                connectionFocusable
                  ? () => onConnectionFocusChange(object.instanceId)
                  : undefined
              }
              onBlur={
                connectionFocusable
                  ? () => onConnectionFocusChange(null)
                  : undefined
              }
            >
              <div
                className="match-replay-stack-ticket-shell"
                ref={
                  onRegisterCardShell
                    ? (element) =>
                        onRegisterCardShell(object.instanceId, element)
                    : undefined
                }
              >
                <ReplayCardPreviewAnchor preview={preview}>
                  <a
                    className="match-replay-stack-ticket-link"
                    href={preview?.scryfallUrl ?? cardFallbackHref(card)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open ${name} on Scryfall${targetLabel ? `, targeting ${targetLabel}` : ""}`}
                    title={`${name} • ${timelinePlayerLabel(object.playerSide)}${isTop ? " • Top of stack" : ""}${targetLabel ? ` • Targets ${targetLabel}` : ""}`}
                  >
                    <span
                      className="match-replay-stack-ticket-edge"
                      aria-hidden="true"
                    />
                    {preview?.artCropUrl ? (
                      <img
                        className="match-replay-stack-ticket-art"
                        src={preview.artCropUrl}
                        alt=""
                        loading="eager"
                        decoding="async"
                        width={48}
                        height={34}
                      />
                    ) : null}
                    <span className="match-replay-stack-ticket-name">
                      {name}
                    </span>
                    {manaCost ? <ManaCostDisplay manaCost={manaCost} /> : null}
                    <span className="match-replay-stack-ticket-owner">
                      {object.playerSide === "self" ? "You" : "Opp"}
                    </span>
                    {targetLabel ? (
                      <span
                        className="match-replay-stack-ticket-target"
                        title={`Targets ${targetLabel}`}
                      >
                        → {targetLabel}
                      </span>
                    ) : null}
                    {isTop ? (
                      <span className="match-replay-stack-ticket-tag">Top</span>
                    ) : (
                      <span className="match-replay-stack-ticket-index">
                        {index + 1}
                      </span>
                    )}
                  </a>
                </ReplayCardPreviewAnchor>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function MatchReplayBattlefield({
  side,
  plays,
  activePlayID,
  previewByCardID,
}: {
  side: "self" | "opponent";
  plays: MatchCardPlay[];
  activePlayID: number;
  previewByCardID: Map<number, CardPreview | null>;
}) {
  const battlefieldPlays = useMemo(
    () =>
      plays.filter((play) =>
        shouldRenderOnBattlefield(
          play,
          previewByCardID.get(play.cardId) ?? null,
          activePlayID,
        ),
      ),
    [activePlayID, plays, previewByCardID],
  );
  const battlefieldSections = useMemo(() => {
    const sectionOrder = battlefieldSectionOrder(side);
    const grouped = new Map<BattlefieldSectionKind, MatchCardPlay[]>();
    for (const kind of sectionOrder) {
      grouped.set(kind, []);
    }

    for (const play of battlefieldPlays) {
      const preview = previewByCardID.get(play.cardId) ?? null;
      grouped.get(battlefieldSectionKind(preview))?.push(play);
    }

    return sectionOrder
      .map((kind) => ({
        kind,
        label: battlefieldSectionLabel(kind),
        plays: grouped.get(kind) ?? [],
      }))
      .filter((section) => section.plays.length > 0);
  }, [battlefieldPlays, previewByCardID, side]);
  const zoneCounts = useMemo(() => summarizeReplayZones(plays), [plays]);
  const sideBadges = (
    ["graveyard", "exile", "revealed"] as BoardZoneKind[]
  ).filter((kind) => (zoneCounts.get(kind) ?? 0) > 0);

  return (
    <section
      className={`match-replay-lane is-${side}`}
      aria-label={`${timelinePlayerLabel(side)} battlefield`}
    >
      <div className="match-replay-lane-head">
        <div>
          <p className="match-replay-lane-title">
            {timelinePlayerLabel(side)} Battlefield
          </p>
          <p className="match-replay-lane-subtitle">
            {battlefieldPlays.length} observed on board
            {sideBadges.length > 0
              ? ` • ${sideBadges.map((kind) => `${zoneCounts.get(kind)} ${boardZoneLabel(kind).toLowerCase()}`).join(" • ")}`
              : ""}
          </p>
        </div>
      </div>
      {battlefieldPlays.length === 0 ? (
        <p className="match-replay-empty">No battlefield cards observed yet.</p>
      ) : (
        <CompactBattlefieldRows
          side={side}
          sections={battlefieldSections}
          renderSection={(section) => (
            <section
              key={section.kind}
              className={`match-replay-zone-group is-${section.kind}`}
              aria-label={`${timelinePlayerLabel(side)} ${section.label.toLowerCase()}`}
            >
              <div className="match-replay-zone-group-head">
                <p className="match-replay-zone-group-title">{section.label}</p>
                <p className="match-replay-zone-group-count">
                  {section.plays.length}
                </p>
              </div>
              <div className="match-replay-card-row is-sectioned">
                {section.plays.map((play) => (
                  <MatchReplayCard
                    key={play.id}
                    play={play}
                    preview={previewByCardID.get(play.cardId) ?? null}
                    active={play.id === activePlayID}
                  />
                ))}
              </div>
            </section>
          )}
        />
      )}
    </section>
  );
}
