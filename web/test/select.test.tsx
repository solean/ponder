import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Select, labelOptions, typeaheadIndex, withAllOption, type SelectOption } from "../src/components/Select";

let root: Root;
let container: HTMLDivElement;
let dom: Window;
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  dom = new Window();
  const globals = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    PointerEvent: dom.PointerEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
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

const OPTIONS: SelectOption[] = [
  { value: "", label: "All events" },
  { value: "pick-two", label: "Pick Two Draft", dividerBefore: true },
  { value: "play", label: "Play" },
  { value: "premier", label: "Premier Draft" },
  { value: "quick", label: "Quick Draft" },
];

let changes: string[] = [];

function Harness({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <span id="event-label">Event</span>
      <Select
        labelledBy="event-label"
        value={value}
        options={OPTIONS}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
      <button type="button" id="outside">
        Outside
      </button>
    </>
  );
}

function render(initial?: string) {
  changes = [];
  act(() => root.render(<Harness initial={initial} />));
}

function trigger() {
  return container.querySelector<HTMLButtonElement>('[role="combobox"]')!;
}
function shown() {
  return trigger().querySelector(".select-value-current")?.textContent;
}
function listbox() {
  return document.querySelector<HTMLElement>('[role="listbox"]');
}
function options() {
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}
function activeLabel() {
  const id = trigger().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id)?.textContent : undefined;
}
function key(name: string, init: KeyboardEventInit = {}) {
  act(() => {
    trigger().dispatchEvent(new dom.KeyboardEvent("keydown", { key: name, bubbles: true, ...init }) as unknown as Event);
  });
}

test("shows the selected label and opens on click", () => {
  render("play");
  expect(shown()).toBe("Play");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(listbox()).toBeNull();

  act(() => trigger().click());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(options().map((option) => option.textContent)).toEqual(OPTIONS.map((option) => option.label));
  expect(options()[2].getAttribute("aria-selected")).toBe("true");
  expect(activeLabel()).toBe("Play");
  expect(document.querySelectorAll(".select-divider")).toHaveLength(1);
});

test("clicking an option selects it and closes", () => {
  render();
  act(() => trigger().click());
  act(() => options()[3].click());
  expect(changes).toEqual(["premier"]);
  expect(listbox()).toBeNull();
  expect(shown()).toBe("Premier Draft");
});

test("re-picking the current option doesn't fire onChange", () => {
  render("play");
  act(() => trigger().click());
  act(() => options()[2].click());
  expect(changes).toEqual([]);
  expect(listbox()).toBeNull();
});

test("arrow keys move the highlight and Enter commits", () => {
  render();
  key("ArrowDown");
  expect(listbox()).not.toBeNull();
  expect(activeLabel()).toBe("All events");
  key("ArrowDown");
  key("ArrowDown");
  expect(activeLabel()).toBe("Play");
  key("ArrowUp");
  expect(activeLabel()).toBe("Pick Two Draft");
  key("End");
  expect(activeLabel()).toBe("Quick Draft");
  key("ArrowDown");
  expect(activeLabel()).toBe("Quick Draft");
  key("Home");
  expect(activeLabel()).toBe("All events");
  key("ArrowDown");
  key("Enter");
  expect(changes).toEqual(["pick-two"]);
  expect(listbox()).toBeNull();
});

test("Escape closes without changing the value", () => {
  render("play");
  key("Enter");
  key("ArrowDown");
  key("Escape");
  expect(listbox()).toBeNull();
  expect(changes).toEqual([]);
  expect(shown()).toBe("Play");
});

test("typing jumps to a matching option", () => {
  render();
  key("q");
  expect(listbox()).not.toBeNull();
  expect(activeLabel()).toBe("Quick Draft");
});

test("a pointer press outside closes the menu", () => {
  render();
  act(() => trigger().click());
  act(() => {
    document
      .getElementById("outside")!
      .dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
  });
  expect(listbox()).toBeNull();
});

test("names the combobox from its label and value", () => {
  render();
  const ids = trigger().getAttribute("aria-labelledby")!.split(" ");
  expect(ids[0]).toBe("event-label");
  expect(ids[1]).toBe(trigger().id);
  act(() => trigger().click());
  expect(trigger().getAttribute("aria-controls")).toBe(listbox()!.id);
});

test("typeaheadIndex cycles a repeated letter and matches prefixes", () => {
  const labels = ["All", "Pick Two Draft", "Play", "Premier Draft", "Quick Draft"];
  expect(typeaheadIndex(labels, "p", -1)).toBe(1);
  expect(typeaheadIndex(labels, "p", 1)).toBe(2);
  expect(typeaheadIndex(labels, "pp", 2)).toBe(3);
  expect(typeaheadIndex(labels, "p", 3)).toBe(1);
  expect(typeaheadIndex(labels, "pr", 1)).toBe(3);
  expect(typeaheadIndex(labels, "pi", 1)).toBe(1);
  expect(typeaheadIndex(labels, "z", 0)).toBe(-1);
});

test("sizes the trigger to every option and hides the copies from assistive tech", () => {
  render();
  const sizers = [...trigger().querySelectorAll(".select-value-sizer")];
  expect(sizers.map((sizer) => sizer.textContent)).toEqual(OPTIONS.map((option) => option.label));
  expect(trigger().querySelector(".select-value-sizers")?.getAttribute("aria-hidden")).toBe("true");
});

test("a press on a wrapping label toggles the menu once", () => {
  changes = [];
  act(() =>
    root.render(
      <label>
        <span id="wrap-text">Season</span>
        <Select size="sm" value="" options={OPTIONS} onChange={(next) => changes.push(next)} />
      </label>,
    ),
  );
  expect(trigger().className).toContain("select-trigger--sm");
  act(() => trigger().click());
  expect(listbox()).not.toBeNull();
  expect(listbox()!.className).toContain("select-menu--sm");
  const text = document.getElementById("wrap-text")!;
  act(() => {
    text.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
  });
  // The press alone must not close it: the click that follows toggles it.
  expect(listbox()).not.toBeNull();
  act(() => trigger().click());
  expect(listbox()).toBeNull();
});

test("option helpers keep order and set the All divider", () => {
  expect(labelOptions({ "": "All players", top: "Top players" })).toEqual([
    { value: "", label: "All players" },
    { value: "top", label: "Top players" },
  ]);
  expect(withAllOption("All sets", ["FRA", "HOB"], (code) => `Set ${code}`)).toEqual([
    { value: "", label: "All sets" },
    { value: "FRA", label: "Set FRA", dividerBefore: true },
    { value: "HOB", label: "Set HOB", dividerBefore: false },
  ]);
});
