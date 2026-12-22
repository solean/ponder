import { expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { limitedMatchupKey } from "../src/lib/events";

mock.module("../src/components/ManaSymbol", () => ({ ManaSymbol: () => null }));
const { LimitedMatchupsPanel } = await import("../src/components/MatchupPanels");

test("deck matchups isolate Cube from other setless events without a set lookup", () => {
  const client = new QueryClient();
  const pool = { setCode: "", matches: { wins: 3, losses: 2, games: 5, draws: 0 }, deckCount: 1, rows: [], colorGroups: [] };
  client.setQueryData(["limited-matchups", null], {
    sets: [{ ...pool, poolKey: "Powered Cube Draft" }, { ...pool, poolKey: "" }],
  });
  const render = (poolKey?: string) => renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <LimitedMatchupsPanel poolKey={poolKey} />
    </QueryClientProvider>,
  );
  const html = render(limitedMatchupKey("CubeDraft_Powered_20261215"));
  expect(html).toContain("Powered Cube Draft");
  expect(html).not.toContain("Unknown set");
  expect(render()).toContain("Unknown set");
  expect(render(limitedMatchupKey("MysteryDraft"))).not.toContain("Powered Cube Draft");
  expect(limitedMatchupKey("PremierDraft_FRA_20260929")).toBe("FRA");
  expect(client.getQueryCache().findAll({ queryKey: ["sets"] }).map((q) => q.queryKey)).toEqual([["sets", []]]);
  client.clear();
});
