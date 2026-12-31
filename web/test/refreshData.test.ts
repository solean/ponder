import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { liveHistoryRefresh } from "../src/lib/refreshData";

test("the first revision replaces an in-flight empty startup snapshot", async () => {
  const client = new QueryClient();
  const stale = Promise.withResolvers<number>();
  let calls = 0;
  const overview = new QueryObserver(client, {
    queryKey: ["overview"],
    queryFn: () => ++calls === 1 ? stale.promise : Promise.resolve(1),
  });
  const unsubscribe = overview.subscribe(() => {});
  try {
    expect(calls).toBe(1);
    await liveHistoryRefresh(client)(1, null);
    stale.resolve(0);
    await stale.promise;
    expect(calls).toBe(2);
    expect(client.getQueryData(["overview"])).toBe(1);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("polls coalesce committed batches and live ID changes, including during a slow refresh", async () => {
  const client = new QueryClient();
  const slow = Promise.withResolvers<string>();
  let calls = 0;
  const deck = new QueryObserver(client, {
    queryKey: ["deck", 1],
    initialData: "initial",
    staleTime: Infinity,
    queryFn: () => ++calls === 1 ? slow.promise : Promise.resolve("latest"),
  });
  const unsubscribe = deck.subscribe(() => {});
  try {
    const refresh = liveHistoryRefresh(client);
    await refresh(0, null);
    expect(calls).toBe(0);
    const first = refresh(4, 1);
    await refresh(4, 1);
    await refresh(5, 1);
    await refresh(8, null);
    expect(calls).toBe(1);
    slow.resolve("old");
    await first;
    await refresh(8, null);
    expect(calls).toBe(2);
    expect(client.getQueryData(["deck", 1])).toBe("latest");
    await refresh(8, 2);
    expect(calls).toBe(3);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test("history refresh invalidates inactive views and leaves independent data and replay payloads cached", async () => {
  const client = new QueryClient();
  const affected = ["overview", "matches", "deck-analytics", "deck-matchups", "drafts", "draft-picks",
    "rank-history", "economy", "match-replay-status", "limited-matchups", "matchup-refs"];
  const retained = ["live", "match-replay", "card-preview", "card-stats", "features"];
  for (const key of [...affected, ...retained]) client.setQueryData([key, 1], "cached");
  await liveHistoryRefresh(client)(3, null);
  for (const key of affected) expect(client.getQueryState([key, 1])?.isInvalidated).toBe(true);
  for (const key of retained) expect(client.getQueryState([key, 1])?.isInvalidated).toBe(false);
  client.clear();
});
