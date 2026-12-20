import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { DateRangePicker } from "../src/components/DateRangePicker";
import {
  countByDay,
  countInRange,
  dateRangePresets,
  formatDayRange,
  matchingPreset,
  monthWeeks,
  shiftMonths,
  type DayRange,
} from "../src/lib/dateRange";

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

const TODAY = "2026-12-20";
const COUNTS = new Map([
  ["2026-11-03", 22],
  ["2026-11-14", 9],
  ["2026-12-01", 4],
  ["2026-12-16", 8],
  ["2026-12-19", 3],
]);

let changes: DayRange[] = [];

function Harness({ initial }: { initial: DayRange }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <span id="date-label">Date</span>
      <DateRangePicker
        labelledBy="date-label"
        value={value}
        dayCounts={COUNTS}
        today={TODAY}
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

function render(initial: DayRange = { from: "", to: "" }) {
  changes = [];
  act(() => root.render(<Harness initial={initial} />));
}

function trigger() {
  return container.querySelector<HTMLButtonElement>(".date-range-trigger")!;
}
function shown() {
  return trigger().querySelector(".date-range-value")?.textContent;
}
function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}
function monthTitle() {
  return dialog()?.querySelector(".date-range-month-title")?.textContent;
}
function day(n: number) {
  return [...document.querySelectorAll<HTMLButtonElement>(".date-range-day")].find(
    (button) => button.textContent === String(n),
  )!;
}
function preset(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>(".date-range-preset")].find(
    (button) => button.textContent === label,
  )!;
}
function summary() {
  return dialog()?.querySelector(".date-range-summary")?.textContent;
}
function keyOn(target: Element, name: string, init: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(new dom.KeyboardEvent("keydown", { key: name, bubbles: true, ...init }) as unknown as Event);
  });
}

test("shows the preset name, or the range, on the trigger", () => {
  render({ from: "2026-11-21", to: TODAY });
  expect(shown()).toBe("Last 30 days");
  act(() => root.render(<Harness key="b" initial={{ from: "2026-11-14", to: "2026-12-19" }} />));
  expect(shown()).toBe("Nov 14 – Dec 19");
  act(() => root.render(<Harness key="c" initial={{ from: "", to: "" }} />));
  expect(shown()).toBe("Any date");
});

test("opens on the month of the range, with dots and counts", () => {
  render({ from: "2026-11-01", to: "2026-11-20" });
  act(() => trigger().click());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(trigger().getAttribute("aria-controls")).toBe(dialog()!.id);
  expect(monthTitle()).toBe("November 2026");
  expect(day(3).classList.contains("has-matches")).toBe(true);
  expect(day(4).classList.contains("has-matches")).toBe(false);
  expect(day(3).getAttribute("aria-label")).toBe("Tuesday, November 3, 2026, 22 matches");
  expect(day(1).classList.contains("is-endpoint")).toBe(true);
  expect(summary()).toBe("Nov 1 – Nov 20 · 31 matches");
});

test("a preset applies and closes", () => {
  render();
  act(() => trigger().click());
  act(() => preset("Last 7 days").click());
  expect(changes).toEqual([{ from: "2026-12-14", to: TODAY }]);
  expect(dialog()).toBeNull();
  expect(shown()).toBe("Last 7 days");
});

test("two clicks pick a range in either order", () => {
  render();
  act(() => trigger().click());
  act(() => day(16).click());
  expect(changes).toEqual([]);
  expect(summary()).toContain("pick an end date");
  act(() => day(1).click());
  expect(changes).toEqual([{ from: "2026-12-01", to: "2026-12-16" }]);
  expect(dialog()).toBeNull();
  expect(shown()).toBe("Dec 1 – Dec 16");
});

test("clicking one day twice picks that day", () => {
  render();
  act(() => trigger().click());
  act(() => day(19).click());
  act(() => day(19).click());
  expect(changes).toEqual([{ from: "2026-12-19", to: "2026-12-19" }]);
});

test("future days and months can't be picked", () => {
  render();
  act(() => trigger().click());
  expect(monthTitle()).toBe("December 2026");
  expect(day(21).disabled).toBe(true);
  expect(day(20).disabled).toBe(false);
  const next = dialog()!.querySelector<HTMLButtonElement>('[aria-label="Next month"]')!;
  expect(next.disabled).toBe(true);
  act(() => dialog()!.querySelector<HTMLButtonElement>('[aria-label="Previous month"]')!.click());
  expect(monthTitle()).toBe("November 2026");
});

test("arrow keys move the focused day across months", () => {
  render({ from: "2026-12-01", to: "2026-12-01" });
  act(() => trigger().click());
  const grid = dialog()!.querySelector('[role="grid"]')!;
  expect(grid.querySelector('button[tabindex="0"]')!.textContent).toBe("1");
  keyOn(grid, "ArrowLeft");
  expect(monthTitle()).toBe("November 2026");
  expect(grid.querySelector('button[tabindex="0"]')!.textContent).toBe("30");
  keyOn(grid, "PageDown");
  expect(monthTitle()).toBe("December 2026");
  keyOn(grid, "ArrowDown", {});
  keyOn(grid, "ArrowDown", {});
  keyOn(grid, "ArrowDown", {});
  // Never past today.
  expect(grid.querySelector('button[tabindex="0"]')!.textContent).toBe("20");
});

test("Escape drops a half-picked range, then closes", () => {
  render({ from: "2026-12-01", to: "2026-12-16" });
  act(() => trigger().click());
  act(() => day(5).click());
  keyOn(dialog()!, "Escape");
  expect(dialog()).not.toBeNull();
  expect(summary()).toBe("Dec 1 – Dec 16 · 12 matches");
  keyOn(dialog()!, "Escape");
  expect(dialog()).toBeNull();
  expect(changes).toEqual([]);
});

test("Clear empties the range", () => {
  render({ from: "2026-12-01", to: "2026-12-16" });
  act(() => trigger().click());
  act(() => dialog()!.querySelector<HTMLButtonElement>(".date-range-clear")!.click());
  expect(changes).toEqual([{ from: "", to: "" }]);
  expect(shown()).toBe("Any date");
});

test("a pointer press outside closes it", () => {
  render();
  act(() => trigger().click());
  act(() => {
    document
      .getElementById("outside")!
      .dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
  });
  expect(dialog()).toBeNull();
});

test("presets are computed from today", () => {
  const presets = dateRangePresets(TODAY);
  const byId = Object.fromEntries(presets.map((p) => [p.id, { from: p.from, to: p.to }]));
  expect(byId.yesterday).toEqual({ from: "2026-12-19", to: "2026-12-19" });
  expect(byId["30d"]).toEqual({ from: "2026-11-21", to: TODAY });
  expect(byId.month).toEqual({ from: "2026-12-01", to: TODAY });
  expect(byId["last-month"]).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  expect(dateRangePresets("2026-03-31").find((p) => p.id === "last-month")).toMatchObject({
    from: "2026-02-01",
    to: "2026-02-28",
  });
  expect(matchingPreset({ from: "", to: "" }, presets)?.label).toBe("Any date");
});

test("formats ranges, open ends and other years", () => {
  expect(formatDayRange({ from: "2026-11-14", to: "2026-11-14" }, TODAY)).toBe("Nov 14");
  expect(formatDayRange({ from: "2026-11-14", to: "" }, TODAY)).toBe("Since Nov 14");
  expect(formatDayRange({ from: "", to: "2026-11-14" }, TODAY)).toBe("Until Nov 14");
  expect(formatDayRange({ from: "2025-12-30", to: "2026-01-04" }, TODAY)).toBe("Dec 30, 2025 – Jan 4");
});

test("month grids, month shifts and day counts", () => {
  const weeks = monthWeeks("2026-11-01");
  expect(weeks).toHaveLength(5);
  expect(weeks[0][0]).toBe("2026-11-01");
  expect(monthWeeks("2026-12-01")[0].slice(0, 3)).toEqual([null, null, "2026-12-01"]);
  expect(shiftMonths("2026-03-31", -1)).toBe("2026-02-28");
  expect(countInRange(COUNTS, { from: "2026-12-01", to: "" })).toBe(15);
  expect(countInRange(COUNTS, { from: "", to: "" })).toBe(46);
  const local = new Date(2026, 10, 3, 23, 30).toISOString();
  expect(countByDay([local, local, "nonsense"])).toEqual(new Map([["2026-11-03", 2]]));
});
