import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import { patchCachedMatch } from "../src/lib/matchCache";
import { fetchMatchHistory } from "../src/lib/matchHistory";
import type { Match, MatchIndexEntry } from "../src/lib/types";

const match = (id: number) => ({ id, opponent: `Player${id}` }) as Match;

/** Serves ids total…1 newest first, `size` at a time, as the server does. */
function pages(total: number, size: number, reportedTotal = total) {
  const asked: (number | undefined)[] = [];
  const fetchPage = async (before?: number) => {
    asked.push(before);
    const newest = before === undefined ? total : before - 1;
    const matches = Array.from({ length: Math.min(size, newest) }, (_, index) => match(newest - index));
    return { matches, total: reportedTotal };
  };
  return { asked, fetchPage };
}

test("a history that fits one page takes one request", async () => {
  const { asked, fetchPage } = pages(3, 3);
  expect((await fetchMatchHistory(fetchPage)).matches.map(({ id }) => id)).toEqual([3, 2, 1]);
  expect(asked).toEqual([undefined]);
});

test("a longer history continues from the last match of each page", async () => {
  const { asked, fetchPage } = pages(7, 3);
  const { matches, total } = await fetchMatchHistory(fetchPage);
  expect(matches.map(({ id }) => id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  expect(total).toBe(7);
  expect(asked).toEqual([undefined, 5, 2]);
});

test("a match recorded between pages doesn't keep it asking", async () => {
  const { asked, fetchPage } = pages(4, 2, 5);
  expect((await fetchMatchHistory(fetchPage)).total).toBe(4);
  expect(asked).toEqual([undefined, 3, 1]);
  expect((await fetchMatchHistory(pages(0, 2).fetchPage)).matches).toEqual([]);
});

test("a page that fails fails the load, rather than hiding older matches", async () => {
  const { fetchPage } = pages(4, 2);
  const failing = (before?: number) => (before ? Promise.reject(new Error("offline")) : fetchPage());
  await expect(fetchMatchHistory(failing)).rejects.toThrow("offline");
});

test("editing a match's tags updates search at once, and can be undone", async () => {
  const client = new QueryClient();
  const tags = () => client.getQueryData<MatchIndexEntry[]>(["match-index"])?.map((entry) => entry.tags);
  client.setQueryData(["match-index"], [{ id: 1, tags: ["old"] }, { id: 2 }]);
  const undo = await patchCachedMatch(client, 1, { tags: ["new"] });
  expect(tags()).toEqual([["new"], undefined]);
  undo();
  expect(tags()).toEqual([["old"], undefined]);
  client.clear();
});
