import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";

import {
  countInRange,
  dateRangePresets,
  dayDate,
  dayKey,
  formatDayRange,
  matchingPreset,
  monthStart,
  monthWeeks,
  shiftDays,
  shiftMonths,
  type DayRange,
} from "../lib/dateRange";

const VIEWPORT_MARGIN_PX = 8;
const WEEKDAYS = [
  { short: "S", long: "Sunday" },
  { short: "M", long: "Monday" },
  { short: "T", long: "Tuesday" },
  { short: "W", long: "Wednesday" },
  { short: "T", long: "Thursday" },
  { short: "F", long: "Friday" },
  { short: "S", long: "Saturday" },
];
const MONTH_TITLE = new Intl.DateTimeFormat("en-US", { month: "long" });
const DAY_LABEL = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

type Placement = "below" | "above";

interface PopoverPosition {
  top: number;
  left: number;
  placement: Placement;
}

function matchesLabel(count: number): string {
  return `${count} ${count === 1 ? "match" : "matches"}`;
}

function orderedRange(a: string, b: string): DayRange {
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

/**
 * The date range filter drawn in the control kit (IXN-177): one trigger that
 * opens presets beside a month calendar. Pick a preset, or click two days for
 * a range. `dayCounts` (matches per YYYY-MM-DD) marks the days that have
 * matches and counts what a range holds.
 */
export function DateRangePicker({
  value,
  onChange,
  dayCounts,
  labelledBy,
  ariaLabel,
  id,
  today: todayProp,
}: {
  value: DayRange;
  onChange: (range: DayRange) => void;
  dayCounts?: ReadonlyMap<string, number>;
  /** Id of the visible label, if there is one. */
  labelledBy?: string;
  ariaLabel?: string;
  /** The trigger's id. */
  id?: string;
  /** Today as YYYY-MM-DD; defaults to the local date. For tests. */
  today?: string;
}) {
  const generatedId = useId();
  const baseId = id ?? `date-range-${generatedId.replace(/:/g, "")}`;
  const dialogId = `${baseId}-dialog`;
  const titleId = `${baseId}-month`;
  const today = todayProp ?? dayKey(new Date());
  const presets = useMemo(() => dateRangePresets(today), [today]);
  const preset = matchingPreset(value, presets);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const focusDayPending = useRef(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const [viewMonth, setViewMonth] = useState(() => monthStart(today));
  const [focusDay, setFocusDay] = useState(today);
  // The first day clicked, while the second is still to come.
  const [anchor, setAnchor] = useState("");
  const [hoverDay, setHoverDay] = useState("");

  const openPopover = useCallback(() => {
    const start = value.to || value.from || today;
    const day = start > today ? today : start;
    setViewMonth(monthStart(day));
    setFocusDay(day);
    setAnchor("");
    setHoverDay("");
    focusDayPending.current = true;
    setOpen(true);
  }, [value.from, value.to, today]);

  const closePopover = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setPosition(null);
    setAnchor("");
    setHoverDay("");
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  function commit(range: DayRange) {
    closePopover(true);
    if (range.from !== value.from || range.to !== value.to) onChange(range);
  }

  // Places the popover flush under the trigger, or above it when there's more
  // room there. Returns false once the trigger has left the viewport.
  const place = useCallback((): boolean => {
    const trigger = triggerRef.current;
    if (!trigger?.isConnected) return false;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
    const dialog = dialogRef.current;
    const height = dialog?.offsetHeight ?? 0;
    const width = dialog?.offsetWidth ?? 0;
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_MARGIN_PX;
    const spaceAbove = rect.top - VIEWPORT_MARGIN_PX;
    const placement: Placement = height <= spaceBelow || spaceBelow >= spaceAbove ? "below" : "above";
    // Overlap the trigger's border by 1px so the two read as one box.
    const top = placement === "below" ? rect.bottom - 1 : rect.top + 1 - height;
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(rect.left, window.innerWidth - width - VIEWPORT_MARGIN_PX));
    setPosition((current) =>
      current && current.top === top && current.left === left && current.placement === placement
        ? current
        : { top, left, placement },
    );
    return true;
  }, []);

  useLayoutEffect(() => {
    if (open && !place()) closePopover(false);
  });

  // Move focus to the calendar day on open and as the keyboard moves it.
  const placed = position !== null;
  useEffect(() => {
    if (!open || !placed || !focusDayPending.current) return;
    const button = gridRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]');
    if (!button) return;
    focusDayPending.current = false;
    button.focus();
  }, [open, placed, focusDay, viewMonth]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (dialogRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closePopover(false);
    }
    function handleReflow(event: Event) {
      if (event.target instanceof Node && dialogRef.current?.contains(event.target)) return;
      if (!place()) closePopover(false);
    }
    function handleBlur() {
      closePopover(false);
    }
    document.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("scroll", handleReflow, true);
    window.addEventListener("resize", handleReflow);
    window.addEventListener("blur", handleBlur);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("scroll", handleReflow, true);
      window.removeEventListener("resize", handleReflow);
      window.removeEventListener("blur", handleBlur);
    };
  }, [open, place, closePopover]);

  function moveFocus(day: string) {
    const next = day > today ? today : day;
    focusDayPending.current = true;
    setFocusDay(next);
    setViewMonth(monthStart(next));
    if (anchor) setHoverDay(next);
  }

  function pickDay(day: string) {
    if (!anchor) {
      setAnchor(day);
      setHoverDay(day);
      setFocusDay(day);
      return;
    }
    commit(orderedRange(anchor, day));
  }

  function showMonth(month: string) {
    setViewMonth(month);
  }

  function handleGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, () => string> = {
      ArrowLeft: () => shiftDays(focusDay, -1),
      ArrowRight: () => shiftDays(focusDay, 1),
      ArrowUp: () => shiftDays(focusDay, -7),
      ArrowDown: () => shiftDays(focusDay, 7),
      Home: () => shiftDays(focusDay, -dayDate(focusDay).getDay()),
      End: () => shiftDays(focusDay, 6 - dayDate(focusDay).getDay()),
      PageUp: () => shiftMonths(focusDay, event.shiftKey ? -12 : -1),
      PageDown: () => shiftMonths(focusDay, event.shiftKey ? 12 : 1),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    moveFocus(move());
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // Escape first drops a half-picked range, then closes.
      if (anchor) {
        setAnchor("");
        setHoverDay("");
      } else {
        closePopover(true);
      }
      return;
    }
    if (event.key !== "Tab") return;
    // Keep Tab inside the popover while it's open.
    const focusables = [
      ...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"])') ?? []),
    ];
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      openPopover();
    }
  }

  // While a range is half-picked, the calendar previews it to the hovered day.
  const shown: DayRange = anchor ? orderedRange(anchor, hoverDay || anchor) : value;
  const shownLabel = formatDayRange(shown, today);
  const shownCount = dayCounts ? countInRange(dayCounts, shown) : null;
  const triggerLabel = preset ? preset.label : formatDayRange(value, today);
  const weeks = monthWeeks(viewMonth);
  const monthDays = weeks.flat().filter((day): day is string => day !== null);
  const tabbableDay = monthDays.includes(focusDay)
    ? focusDay
    : monthDays.includes(today)
      ? today
      : monthDays[0];
  const atCurrentMonth = viewMonth >= monthStart(today);
  const labelledByIds = labelledBy ? `${labelledBy} ${baseId}` : undefined;

  function dayClass(day: string): { cell: string; button: string } {
    const { from, to } = shown;
    const inRange = Boolean(from || to) && (!from || day >= from) && (!to || day <= to);
    const isStart = day === from;
    const isEnd = day === to;
    const cell = [
      "date-range-cell",
      inRange ? "is-in-range" : "",
      isStart ? "is-range-start" : "",
      isEnd ? "is-range-end" : "",
    ];
    const button = [
      "date-range-day",
      isStart || isEnd ? "is-endpoint" : "",
      dayCounts?.get(day) ? "has-matches" : "",
      day === today ? "is-today" : "",
    ];
    return { cell: cell.filter(Boolean).join(" "), button: button.filter(Boolean).join(" ") };
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={baseId}
        type="button"
        className={`select-trigger date-range-trigger${open ? " is-open" : ""}${
          open && position?.placement === "above" ? " is-above" : ""
        }`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-labelledby={labelledByIds}
        aria-label={labelledBy ? undefined : ariaLabel}
        onClick={() => (open ? closePopover(false) : openPopover())}
        onKeyDown={handleTriggerKeyDown}
      >
        <CalendarIcon />
        <span className={`date-range-value${preset ? "" : " is-range"}`}>{triggerLabel}</span>
        <span className="select-chevron" aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <div
              ref={dialogRef}
              id={dialogId}
              role="dialog"
              aria-labelledby={labelledBy}
              aria-label={labelledBy ? undefined : (ariaLabel ?? "Date range")}
              className={`date-range-popover is-${position?.placement ?? "below"}`}
              style={{
                top: position?.top ?? 0,
                left: position?.left ?? 0,
                visibility: position ? "visible" : "hidden",
              }}
              onKeyDown={handleDialogKeyDown}
              onClick={stopPropagation}
              onPointerDown={stopPropagation}
            >
              <div className="date-range-presets" role="group" aria-label="Presets">
                {presets.map((option, index) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`date-range-preset${index === 1 ? " has-divider" : ""}`}
                    aria-pressed={option === preset}
                    onClick={() => commit({ from: option.from, to: option.to })}
                  >
                    <span>{option.label}</span>
                    {option === preset ? <CheckIcon /> : null}
                  </button>
                ))}
              </div>
              <div className="date-range-calendar">
                <div className="date-range-month">
                  <button
                    type="button"
                    className="date-range-nav"
                    aria-label="Previous month"
                    onClick={() => showMonth(shiftMonths(viewMonth, -1))}
                  >
                    <ArrowIcon direction="left" />
                  </button>
                  <span id={titleId} className="date-range-month-title" aria-live="polite">
                    {MONTH_TITLE.format(dayDate(viewMonth))} <span>{viewMonth.slice(0, 4)}</span>
                  </span>
                  <button
                    type="button"
                    className="date-range-nav"
                    aria-label="Next month"
                    disabled={atCurrentMonth}
                    onClick={() => showMonth(shiftMonths(viewMonth, 1))}
                  >
                    <ArrowIcon direction="right" />
                  </button>
                </div>
                <div
                  ref={gridRef}
                  className="date-range-grid"
                  role="grid"
                  aria-labelledby={titleId}
                  onKeyDown={handleGridKeyDown}
                >
                  <div className="date-range-week" role="row">
                    {WEEKDAYS.map((weekday) => (
                      <span key={weekday.long} className="date-range-weekday" role="columnheader" aria-label={weekday.long}>
                        <span aria-hidden="true">{weekday.short}</span>
                      </span>
                    ))}
                  </div>
                  {weeks.map((week) => (
                    <div key={week.find(Boolean)} className="date-range-week" role="row">
                      {week.map((day, index) => {
                        if (!day) return <span key={`blank-${index}`} className="date-range-cell" role="gridcell" />;
                        const classes = dayClass(day);
                        const count = dayCounts?.get(day) ?? 0;
                        return (
                          <span
                            key={day}
                            className={classes.cell}
                            role="gridcell"
                            aria-selected={classes.cell.includes("is-in-range")}
                          >
                            <button
                              type="button"
                              className={classes.button}
                              tabIndex={day === tabbableDay ? 0 : -1}
                              disabled={day > today}
                              aria-current={day === today ? "date" : undefined}
                              aria-label={`${DAY_LABEL.format(dayDate(day))}${dayCounts ? `, ${matchesLabel(count)}` : ""}`}
                              onClick={() => pickDay(day)}
                              onFocus={() => setFocusDay(day)}
                              onPointerEnter={() => {
                                if (anchor) setHoverDay(day);
                              }}
                            >
                              {Number(day.slice(8, 10))}
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
              <div className="date-range-footer">
                <span className="date-range-summary" aria-live="polite">
                  {shownLabel}
                  {shownCount !== null ? ` · ${matchesLabel(shownCount)}` : ""}
                  {anchor ? <span className="date-range-hint"> · pick an end date</span> : null}
                </span>
                <button
                  type="button"
                  className="date-range-clear"
                  disabled={!value.from && !value.to && !anchor}
                  onClick={() => commit({ from: "", to: "" })}
                >
                  Clear
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function stopPropagation(event: SyntheticEvent) {
  // The popover renders in a portal, but React still bubbles its events to
  // the trigger's ancestors.
  event.stopPropagation();
}

function CalendarIcon() {
  return (
    <svg className="date-range-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1.5" y="2.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth={1.2} />
      <path d="M1.5 5.5h11M4.5 1v3M9.5 1v3" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" />
    </svg>
  );
}

function ArrowIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg width="6" height="10" viewBox="0 0 6 10" aria-hidden="true">
      <path
        d={direction === "left" ? "M5 1L1 5l4 4" : "M1 1l4 4-4 4"}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="select-check" width="12" height="10" viewBox="0 0 12 10" aria-hidden="true">
      <path
        d="M1 5.2l3.4 3.3L11 1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
