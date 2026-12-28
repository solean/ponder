/**
 * Sizes the cards of one battlefield half from the box it has. Each row gets
 * its own card size, so a crowded backline does not shrink the creatures, and
 * rows split onto another line when that makes the cards bigger.
 *
 * The pixel constants follow the board CSS in styles.css.
 */

/** Height over width of a card. A tapped card lies sideways, this many wide. */
export const CARD_RATIO = 88 / 63;

const CARD_GAP_PX = 8;
const GROUP_GAP_PX = 20;
const ROW_GAP_PX = 10;
/** Heading line plus the gap under it. */
const HEADING_PX = 21;
const MIN_CARD_HEIGHT = 44;
const MAX_CARD_HEIGHT = 210;
/** Lands and other permanents sit a size below the creatures. */
const BACKLINE_SCALE = 0.8;
const CREATURE_WEIGHT = 1.5;
const MAX_CREATURE_LINES = 3;
/** An extra line has to earn this much, so rows do not split for a pixel. */
const EXTRA_LINE_GAIN = 1.08;
/** Slack for heading widths, which are estimated. */
const WIDTH_SLACK = 0.985;

export type BoardGroup = {
  /** One entry per card or pile: width in cards, plus fixed pixels. */
  piles: { units: number; px: number }[];
  /** The group is never narrower than its heading. */
  headingPx: number;
};

export type BoardLayout = {
  creatureHeight: number;
  landHeight: number;
  utilityHeight: number;
  creatureLines: number;
  /** Non-land permanents on a line of their own rather than beside the lands. */
  splitBackline: boolean;
  /** Zero or negative: how far the cards of each line overlap once they are
      at the smallest size and still too wide. */
  landSqueeze: number;
  utilitySqueeze: number;
};

function pileWidth(pile: { units: number; px: number }, height: number): number {
  return pile.units * (height / CARD_RATIO) + pile.px;
}

function groupWidth(group: BoardGroup, height: number): number {
  const cards = group.piles.reduce(
    (total, pile, index) => total + pileWidth(pile, height) + (index > 0 ? CARD_GAP_PX : 0),
    0,
  );
  return Math.max(cards, group.headingPx);
}

function lineWidth(groups: BoardGroup[], height: number): number {
  return groups.reduce(
    (total, group, index) => total + groupWidth(group, height) + (index > 0 ? GROUP_GAP_PX : 0),
    0,
  );
}

/** Lines the piles take when they wrap at `width`. */
function wrappedLines(group: BoardGroup, height: number, width: number): number {
  let lines = 1;
  let used = 0;
  for (const pile of group.piles) {
    const next = pileWidth(pile, height);
    if (used > 0 && used + CARD_GAP_PX + next > width) {
      lines += 1;
      used = next;
    } else {
      used += (used > 0 ? CARD_GAP_PX : 0) + next;
    }
    if (used > width) return Infinity;
  }
  return lines;
}

/** Margin that pulls a line's cards together until it fits. */
function lineSqueeze(groups: BoardGroup[], height: number, width: number): number {
  const over = lineWidth(groups, height) - width;
  const seams = groups.reduce((total, group) => total + Math.max(0, group.piles.length - 1), 0);
  if (over <= 0 || seams === 0) return 0;
  // Always leave a third of each card in view.
  return -Math.min(over / seams, (height / CARD_RATIO) * 0.67 + CARD_GAP_PX);
}

/** Largest whole height up to `max` that passes, or the minimum card. */
function largestHeight(max: number, fits: (height: number) => boolean): number {
  let low = MIN_CARD_HEIGHT;
  let high = Math.max(MIN_CARD_HEIGHT, Math.floor(max));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function solveBoardLayout({
  width: boxWidth,
  height,
  creatures,
  lands,
  utility,
}: {
  width: number;
  height: number;
  creatures: BoardGroup | null;
  lands: BoardGroup | null;
  utility: BoardGroup[];
}): BoardLayout {
  const width = boxWidth * WIDTH_SLACK;
  const creatureCount = creatures?.piles.length ?? 0;
  const utilityCount = utility.reduce((total, group) => total + group.piles.length, 0);
  const maxBackline = MAX_CARD_HEIGHT * BACKLINE_SCALE;

  let best: BoardLayout | null = null;
  // Cost falls with 1/height, so enlarging a small card counts for more than
  // enlarging one that already reads well.
  let bestCost = Infinity;
  for (const splitBackline of lands && utility.length > 0 ? [false, true] : [false]) {
    const landLine = lands ? [lands] : [];
    const landLimit = largestHeight(maxBackline, (h) =>
      lineWidth(splitBackline ? landLine : [...landLine, ...utility], h) <= width,
    );
    const utilityLimit = splitBackline
      ? largestHeight(maxBackline, (h) => lineWidth(utility, h) <= width)
      : landLimit;

    const maxLines = Math.min(MAX_CREATURE_LINES, Math.max(1, creatureCount));
    for (let creatureLines = 1; creatureLines <= maxLines; creatureLines += 1) {
      const creatureLimit = creatures
        ? largestHeight(MAX_CARD_HEIGHT, (h) => wrappedLines(creatures, h, width) <= creatureLines)
        : MAX_CARD_HEIGHT;
      const rows = splitBackline ? 3 : 2;
      const room =
        height -
        rows * HEADING_PX -
        (rows - 1) * ROW_GAP_PX -
        (creatureLines - 1) * CARD_GAP_PX;
      const sizesAt = (scale: number) => ({
        creatureHeight: Math.max(MIN_CARD_HEIGHT, Math.min(scale, creatureLimit)),
        landHeight: Math.max(MIN_CARD_HEIGHT, Math.min(Math.floor(scale * BACKLINE_SCALE), landLimit)),
        utilityHeight: Math.max(MIN_CARD_HEIGHT, Math.min(Math.floor(scale * BACKLINE_SCALE), utilityLimit)),
      });
      const usedAt = (scale: number) => {
        const sizes = sizesAt(scale);
        return (
          creatureLines * sizes.creatureHeight +
          sizes.landHeight +
          (splitBackline ? sizes.utilityHeight : 0)
        );
      };
      const scale = largestHeight(MAX_CARD_HEIGHT, (candidate) => usedAt(candidate) <= room);
      if (best && usedAt(scale) > room) continue;

      const sizes = sizesAt(scale);
      const cost =
        (CREATURE_WEIGHT * Math.max(1, creatureCount)) / sizes.creatureHeight +
        (lands?.piles.length ?? 0) / sizes.landHeight +
        utilityCount / sizes.utilityHeight;
      if (!best || cost * EXTRA_LINE_GAIN < bestCost) {
        const landSqueeze = lineSqueeze(
          splitBackline ? landLine : [...landLine, ...utility],
          sizes.landHeight,
          width,
        );
        best = {
          ...sizes,
          creatureLines,
          splitBackline,
          landSqueeze,
          utilitySqueeze: splitBackline ? lineSqueeze(utility, sizes.utilityHeight, width) : landSqueeze,
        };
        bestCost = cost;
      }
    }
  }
  return best!;
}

export type HandLayout = { cardHeight: number; columns: number; /** Share of a card's width the next one leaves uncovered. */ visible: number };

const MAX_HAND_CARD_HEIGHT = 160;

/** Rows and overlap that show the most of each card in the hand panel. */
export function solveHandLayout({ width, height, count }: { width: number; height: number; count: number }): HandLayout {
  let best: HandLayout = { cardHeight: MIN_CARD_HEIGHT, columns: Math.max(1, count), visible: 0.5 };
  let bestScore = 0;
  for (let rows = 1; rows <= Math.max(1, Math.min(4, count)); rows += 1) {
    const columns = Math.max(1, Math.ceil(count / rows));
    const byHeight = (height - (rows - 1) * CARD_GAP_PX) / rows;
    for (const visible of columns === 1 ? [1] : [1, 0.8, 0.65, 0.5]) {
      const gaps = visible === 1 ? (columns - 1) * CARD_GAP_PX : 0;
      const byWidth = ((width - gaps) / (1 + (columns - 1) * visible)) * CARD_RATIO;
      const cardHeight = Math.floor(Math.min(byHeight, byWidth, MAX_HAND_CARD_HEIGHT));
      const shown = (1 + (columns - 1) * visible) / columns;
      const score = cardHeight * Math.sqrt(shown);
      if (cardHeight > 0 && score > bestScore) {
        best = { cardHeight, columns, visible };
        bestScore = score;
      }
    }
  }
  return best;
}
