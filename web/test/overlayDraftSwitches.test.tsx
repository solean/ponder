import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { api } from "../src/lib/api";
import { DEFAULT_OVERLAY_SETTINGS } from "../src/lib/overlaySettings";
import type { LiveDraft } from "../src/lib/types";

mock.module("../src/components/ManaSymbol", () => ({ ManaSymbol: ({ token }: { token: string }) => <span>{token}</span> }));
const { OverlayPage } = await import("../src/pages/OverlayPage");

const draft: LiveDraft = {
  sessionId: 1, eventName: "PremierDraft_FRA", packNumber: 1, pickNumber: 1, waiting: false,
  pack: [{ cardId: 1, cardName: "First" }], displayPack: [{ cardId: 1, cardName: "First" }],
};
let dom: Window;
let root: Root;
let client: QueryClient;
let spies: { mockRestore: () => void }[];
let fetchDraft: ReturnType<typeof spyOn<typeof api, "liveDraft">>;
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  dom = new Window();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  client.setQueryData(["card-stats", draft.eventName], {
    status: "ok", meanGihWinRate: 0.55, cards: [{ arenaId: 1, gihWinRate: 0.6,
      gihGameCount: 1000, gameCount: 2000, gpWinRate: 0.55, iwd: 0.05, ata: 3, alsa: 4 }],
  });
  client.setQueryData(["card-preview", 1, "First"], null);
  fetchDraft = spyOn(api, "liveDraft").mockImplementation(async () => ({ draft }));
  spies = [fetchDraft, spyOn(api, "live").mockImplementation(async () => ({ live: null }))];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  client.clear();
  for (const spy of spies) spy.mockRestore();
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
}
async function render(showDraft: boolean, draftCardBadges: boolean) {
  const settings = { ...DEFAULT_OVERLAY_SETTINGS, showDraft, draftCardBadges };
  client.setQueryData(["overlay-settings"], settings);
  spies.push(spyOn(api, "overlaySettings").mockImplementation(async () => settings));
  act(() => root.render(<MemoryRouter><QueryClientProvider client={client}><OverlayPage /></QueryClientProvider></MemoryRouter>));
  await flush();
}
const shown = () => ({
  panel: document.querySelector(".overlay-panel-draft") !== null,
  badges: document.querySelector(".draft-card-badge") !== null,
});

for (const [panel, badges] of [[true, true], [true, false], [false, true]] as const) {
  test(`draft overlay with ratings panel ${panel ? "on" : "off"} and card ratings ${badges ? "on" : "off"}`, async () => {
    await render(panel, badges);
    expect(shown()).toEqual({ panel, badges });
    expect(fetchDraft).toHaveBeenCalledTimes(1);
  });
}

test("with both draft switches off, nothing is shown or fetched, even when the window reappears", async () => {
  await render(false, false);
  act(() => { window.dispatchEvent(new dom.Event("ponder:overlay-shown") as unknown as Event); });
  await flush();
  expect(shown()).toEqual({ panel: false, badges: false });
  expect(fetchDraft).not.toHaveBeenCalled();
});

for (const [query, reserved] of [["?cornerButton=1", true], ["", false]] as const) {
  test(`${reserved ? "leaves" : "does not leave"} room for the native corner button at /overlay${query}`, async () => {
    dom.location.href = `http://localhost/overlay${query}`;
    await render(true, false);
    expect(document.querySelector(".overlay-hud.has-corner-button .overlay-panel-draft") !== null).toBe(reserved);
  });
}
