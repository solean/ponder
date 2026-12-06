import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

import { BreadcrumbProvider } from "../src/components/Breadcrumbs";
import { CardPreviewName } from "../src/components/CardPreviewName";

let dom: Window;
let root: Root;
let container: HTMLDivElement;
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  dom = new Window();
  for (const [key, value] of Object.entries({ window: dom, document: dom.document, HTMLElement: dom.HTMLElement, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  await dom.happyDOM.close();
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});

function render(node: React.ReactNode) {
  const client = new QueryClient();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/decks/7"]}>
          <BreadcrumbProvider>{node}</BreadcrumbProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const link = () => container.querySelector("a");

test("a card name links to its card page", () => {
  render(<CardPreviewName cardId={100} cardName="Llanowar Elves" />);
  expect(link()?.getAttribute("href")).toBe("/cards/100");
  expect(link()?.getAttribute("target")).toBeNull();
  expect(link()?.textContent).toBe("Llanowar Elves");
});

test("a name without an Arena ID still links to Scryfall", () => {
  render(<CardPreviewName cardId={0} cardName="Llanowar Elves" />);
  expect(link()?.getAttribute("href")).toContain("scryfall.com");
  expect(link()?.getAttribute("target")).toBe("_blank");
});

test("the overlay's passive names are not links", () => {
  render(<CardPreviewName cardId={100} cardName="Llanowar Elves" passiveHover={false} />);
  expect(link()).toBeNull();
  expect(container.textContent).toBe("Llanowar Elves");
});
