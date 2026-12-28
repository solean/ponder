const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

const isCount = (value: number | undefined): value is number => Number.isSafeInteger(value) && value! >= 0;

type DrawCard = { section: string; remaining?: number; isLand?: boolean };

/**
 * Main-deck copies you haven't seen, any of which could be the next draw. This
 * can be more than the library holds: a card exiled face down has left the
 * library, but still counts as remaining because nobody knows which card it is.
 * Undefined when there is nothing to draw or a count is unknown.
 */
export function unseenCopies(cards: readonly DrawCard[], library: number | undefined): number | undefined {
  if (!isCount(library) || library === 0) return undefined;
  let unseen = 0;
  for (const { section, remaining } of cards) {
    if (section !== "main") continue;
    if (!isCount(remaining)) return undefined;
    unseen += remaining;
  }
  return unseen >= library ? unseen : undefined;
}

/** The chance that the next draw is one of `remaining` copies out of `unseen`. */
export function nextDrawOdds(remaining: number | undefined, unseen: number | undefined): string | undefined {
  if (!isCount(remaining) || !isCount(unseen) || unseen === 0 || remaining > unseen) return undefined;
  return percent.format(remaining / unseen);
}

export function frontFaceIsLand(typeLine?: string): boolean | undefined {
  const front = typeLine?.split("//")[0].trim();
  return front ? /\bland\b/i.test(front) : undefined;
}

/** The chance that the next draw is a land, once every unseen card's type is known. */
export function landDrawOdds(cards: readonly DrawCard[], unseen: number | undefined): string | undefined {
  let lands = 0;
  for (const { section, remaining, isLand } of cards) {
    if (section !== "main" || !remaining) continue;
    if (isLand == null) return undefined;
    if (isLand) lands += remaining;
  }
  return nextDrawOdds(lands, unseen);
}
