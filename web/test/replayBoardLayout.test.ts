import { describe, expect, test } from "bun:test";
import { CARD_RATIO, solveBoardLayout, solveHandLayout, type BoardGroup } from "../src/lib/replay/boardLayout";

const group = (count: number, headingPx = 60): BoardGroup => ({
  piles: Array.from({ length: count }, () => ({ units: 1, px: 0 })),
  headingPx,
});

function usedHeight(layout: ReturnType<typeof solveBoardLayout>): number {
  const rows = layout.splitBackline ? 3 : 2;
  return (
    rows * 21 +
    (rows - 1) * 10 +
    layout.creatureLines * layout.creatureHeight +
    (layout.creatureLines - 1) * 8 +
    layout.landHeight +
    (layout.splitBackline ? layout.utilityHeight : 0)
  );
}

describe("solveBoardLayout", () => {
  test("a crowded backline does not shrink the creatures", () => {
    const sparse = solveBoardLayout({ width: 950, height: 458, creatures: group(2), lands: group(3), utility: [] });
    const crowded = solveBoardLayout({ width: 950, height: 458, creatures: group(2), lands: group(3), utility: [group(12)] });
    expect(sparse.creatureHeight).toBeGreaterThan(180);
    expect(crowded.creatureHeight).toBeGreaterThan(crowded.utilityHeight);
    expect(crowded.creatureHeight).toBeGreaterThan(130);
    // Readable permanents win over oversized creatures.
    expect(crowded.utilityHeight).toBeGreaterThan(85);
  });

  test("splits the backline only when it makes the cards bigger", () => {
    const board = { creatures: group(1), lands: group(6), utility: [group(12)] };
    expect(solveBoardLayout({ width: 900, height: 600, ...board }).splitBackline).toBe(true);
    expect(solveBoardLayout({ width: 900, height: 200, ...board }).splitBackline).toBe(false);
  });

  test("wraps a wide creature row", () => {
    const layout = solveBoardLayout({ width: 700, height: 500, creatures: group(16), lands: group(3), utility: [] });
    expect(layout.creatureLines).toBeGreaterThan(1);
  });

  test("overlaps cards only when they are at their smallest and still too wide", () => {
    const board = { creatures: group(2), lands: group(4), utility: [group(12)] };
    const roomy = solveBoardLayout({ width: 1200, height: 460, ...board });
    const tight = solveBoardLayout({ width: 400, height: 160, ...board });
    expect(roomy.landSqueeze).toBe(0);
    expect(tight.landHeight).toBe(44);
    expect(tight.landSqueeze).toBeLessThan(0);
  });

  test("fits the box at any size that has room for the smallest cards", () => {
    for (const width of [600, 800, 1200]) {
      for (const height of [190, 240, 340, 480, 700]) {
        for (const counts of [[0, 0, 0], [1, 4, 0], [2, 3, 8], [9, 5, 3], [18, 6, 6]]) {
          const layout = solveBoardLayout({
            width,
            height,
            creatures: counts[0] ? group(counts[0]) : null,
            lands: counts[1] ? group(counts[1]) : null,
            utility: counts[2] ? [group(counts[2])] : [],
          });
          expect(usedHeight(layout)).toBeLessThanOrEqual(height);
        }
      }
    }
  });
});

describe("solveHandLayout", () => {
  test("keeps every card inside the panel", () => {
    for (const count of [0, 1, 5, 7, 10]) {
      for (const [width, height] of [[180, 168], [248, 430]]) {
        const { cardHeight, columns, visible } = solveHandLayout({ width, height, count });
        const rows = Math.ceil(Math.max(1, count) / columns);
        const gaps = visible === 1 ? (columns - 1) * 8 : 0;
        expect((cardHeight / CARD_RATIO) * (1 + (columns - 1) * visible) + gaps).toBeLessThanOrEqual(width + 0.01);
        expect(rows * cardHeight + (rows - 1) * 8).toBeLessThanOrEqual(height);
      }
    }
  });
});
