import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DraftCardBadges } from "../src/components/DraftCardBadges";
import { draftBadgePosition, draftPackLeft } from "../src/lib/draftBadgeLayout";
import type { LiveDraft } from "../src/lib/types";

const draft: LiveDraft = {
  sessionId: 1, eventName: "PremierDraft_FRA", packNumber: 1, pickNumber: 2, waiting: false,
  pack: [{ cardId: 2, cardName: "Second" }, { cardId: 1, cardName: "First" }, { cardId: 1, cardName: "First" }],
  displayPack: [{ cardId: 1, cardName: "First" }, { cardId: 1, cardName: "First" }, { cardId: 2, cardName: "Second" }],
};
function render(value: LiveDraft, status = "ok", printingAliases?: Record<string, number>) {
  const client = new QueryClient();
  client.setQueryData(["card-stats", value.eventName], {
    status, printingAliases, meanGihWinRate: 0.55, cards: [{ arenaId: 1, gihWinRate: 0.6, gihGameCount: 1000, gameCount: 2000,
      gpWinRate: 0.55, iwd: 0.05, ata: 3, alsa: 4 }],
  });
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>
    <DraftCardBadges draft={value} />
  </QueryClientProvider>);
  client.clear();
  return html;
}

describe("on-card draft ratings", () => {
  test("shows a Cube rating for an equivalent printing", () => {
    const html = render({ ...draft, eventName: "CubeDraft_Powered_20261215" }, "ok", { 2: 1 });
    expect(html).toContain("Second: 60.0% GIH win rate");
  });
  test("uses display order, keeps duplicates, and marks missing ratings", () => {
    const html = render(draft);
    expect(html.match(/aria-label="First: 60.0% GIH win rate"/g)?.length).toBe(2);
    expect(html.indexOf('aria-label="First:')).toBeLessThan(html.indexOf('aria-label="Second:'));
    expect(html).toContain('Second: no GIH win rate available');
  });
  test("hides badges while waiting or without complete display metadata/ratings", () => {
    expect(render({ ...draft, waiting: true })).toBe("");
    expect(render({ ...draft, displayPack: undefined })).toBe("");
    expect(render({ ...draft, displayPack: draft.displayPack!.slice(1) })).toBe("");
    expect(render(draft, "unsupported")).toBe("");
  });
  test("uses the grid for Arena's deck view, and the column grid when it is unknown", () => {
    expect(render(draft)).toBe(render({ ...draft, deckView: "column" }));
    expect(render({ ...draft, deckView: "list" })).not.toBe(render(draft));
    // The first card of the second row sits under the first card.
    expect(draftBadgePosition(8).left).toBe(draftBadgePosition(0).left);
    expect(draftBadgePosition(5, "list").left).toBe(draftBadgePosition(0, "list").left);
  });

  // Cards measured in full-window captures of real drafts, in column view.
  const captures = [
    { name: "16:9 window", width: 2048, height: 1154, left: 350, top: 186, stepX: 171, stepY: 214, cardWidth: 146, cardHeight: 204 },
    { name: "laptop screen below the notch", width: 3024, height: 1890, left: 406, top: 306, stepX: 280, stepY: 350, cardWidth: 238, cardHeight: 333 },
  ];
  for (const capture of captures) {
    test(`places every rating inside its card in a ${capture.name}`, () => {
      const pixels = (value: string, size: number) => {
        const [, offset] = /^calc\(50% \+ (-?[\d.]+)vh\)$/.exec(value)!;
        return size / 2 + Number(offset) * capture.height / 100;
      };
      for (let index = 0; index < 14; index++) {
        const position = draftBadgePosition(index);
        const x = pixels(position.left, capture.width) - (capture.left + (index % 8) * capture.stepX);
        const y = pixels(position.top, capture.height) - (capture.top + Math.floor(index / 8) * capture.stepY);
        expect(Math.abs(x - capture.cardWidth / 2)).toBeLessThan(capture.cardWidth * 0.05);
        expect(y).toBeGreaterThan(capture.cardHeight * 0.75);
        expect(y).toBeLessThan(capture.cardHeight * 0.95);
      }
      const [, edge] = /^calc\(50vw - ([\d.]+)vh\)$/.exec(draftPackLeft())!;
      const packLeft = capture.width / 2 - Number(edge) * capture.height / 100;
      expect(Math.abs(packLeft - capture.left)).toBeLessThan(capture.cardWidth * 0.05);
    });
  }
});
