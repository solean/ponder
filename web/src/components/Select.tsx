import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Draws a rule above this option, e.g. to set "All …" apart from the rest. */
  dividerBefore?: boolean;
}

/** Options from a value → label map, in the map's order. */
export function labelOptions<T extends string>(labels: Record<T, string>): SelectOption<T>[] {
  return (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
}

/**
 * A filter's options: "All …" (the empty value), a rule, then each value.
 * `labelOf` names a value when it isn't its own label.
 */
export function withAllOption(
  allLabel: string,
  values: string[],
  labelOf: (value: string) => string = (value) => value,
): SelectOption[] {
  return [
    { value: "", label: allLabel },
    ...values.map((value, index) => ({ value, label: labelOf(value), dividerBefore: index === 0 })),
  ];
}

const VIEWPORT_MARGIN_PX = 8;
const MENU_MAX_HEIGHT_PX = 320;
const PAGE_STEP = 10;
const TYPEAHEAD_RESET_MS = 500;

type Placement = "below" | "above";

interface MenuPosition {
  top: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  placement: Placement;
}

/**
 * Index of the option type-ahead should land on: the next label after `from`
 * that starts with `query`. Typing one letter repeatedly cycles through the
 * options that start with it.
 */
export function typeaheadIndex(labels: string[], query: string, from: number): number {
  if (!query || labels.length === 0) return -1;
  const needle = query.toLowerCase();
  const repeated = needle.length > 1 && [...needle].every((char) => char === needle[0]);
  const search = repeated ? needle[0] : needle;
  // A fresh single letter or a repeat moves past the current option; a longer
  // query keeps the current one if it still matches.
  const start = search.length === 1 ? from + 1 : Math.max(from, 0);
  for (let offset = 0; offset < labels.length; offset += 1) {
    const index = (start + offset) % labels.length;
    if (labels[index].toLowerCase().startsWith(search)) return index;
  }
  return -1;
}

/**
 * A select drawn in the control kit instead of the native popup (IXN-171).
 * The trigger keeps focus while the menu is open (the WAI-ARIA select-only
 * combobox), so the menu can render in a portal without moving focus.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  labelledBy,
  ariaLabel,
  disabled = false,
  size = "md",
  className = "",
  id,
}: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  /** Id of the visible label, if there is one. */
  labelledBy?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** "sm" is the kit's --control-h-sm, for panel heads and table cells. */
  size?: "md" | "sm";
  className?: string;
  /** The trigger's id, for a `<label htmlFor>`. */
  id?: string;
}) {
  const generatedId = useId();
  const baseId = id ?? `select-${generatedId.replace(/:/g, "")}`;
  const listId = `${baseId}-list`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const typeahead = useRef({ query: "", timer: 0 });

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const optionId = (index: number) => `${baseId}-opt-${index}`;

  const openMenu = useCallback(
    (highlight: number) => {
      if (disabled || options.length === 0) return;
      setActive(Math.min(Math.max(highlight, 0), options.length - 1));
      setOpen(true);
    },
    [disabled, options.length],
  );

  const closeMenu = useCallback(() => {
    setOpen(false);
    setPosition(null);
  }, []);

  function commit(index: number) {
    const option = options[index];
    closeMenu();
    if (option && option.value !== value) onChange(option.value);
  }

  // Places the menu flush under the trigger, or above it when there's more
  // room there. Returns false once the trigger has left the viewport.
  const place = useCallback((): boolean => {
    const trigger = triggerRef.current;
    if (!trigger?.isConnected) return false;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
    const menu = menuRef.current;
    // scrollHeight leaves out the borders; add them back.
    const contentHeight = menu ? menu.scrollHeight + menu.offsetHeight - menu.clientHeight : 0;
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_MARGIN_PX;
    const spaceAbove = rect.top - VIEWPORT_MARGIN_PX;
    const wanted = Math.min(contentHeight, MENU_MAX_HEIGHT_PX);
    const placement: Placement = wanted <= spaceBelow || spaceBelow >= spaceAbove ? "below" : "above";
    const maxHeight = Math.max(0, Math.min(MENU_MAX_HEIGHT_PX, placement === "below" ? spaceBelow : spaceAbove));
    const height = Math.min(wanted, maxHeight);
    // Overlap the trigger's border by 1px so the two read as one box.
    const top = placement === "below" ? rect.bottom - 1 : rect.top + 1 - height;
    const menuWidth = Math.max(rect.width, menu?.offsetWidth ?? 0);
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(rect.left, window.innerWidth - menuWidth - VIEWPORT_MARGIN_PX));
    const next = { top, left, minWidth: rect.width, maxHeight, placement };
    setPosition((current) =>
      current &&
      current.top === next.top &&
      current.left === next.left &&
      current.minWidth === next.minWidth &&
      current.maxHeight === next.maxHeight &&
      current.placement === next.placement
        ? current
        : next,
    );
    return true;
  }, []);

  useLayoutEffect(() => {
    if (open && !place()) closeMenu();
  }, [open, place, closeMenu, options.length]);

  // Keep the highlighted option in view as the keyboard moves it.
  const placed = position !== null;
  useLayoutEffect(() => {
    if (!open || !placed || active < 0) return;
    document.getElementById(`${baseId}-opt-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, placed, active, baseId]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      // A press on the trigger's <label> clicks the trigger, which toggles the
      // menu itself; closing here too would reopen it.
      const label = (target as Partial<Element>).closest?.("label");
      if (label && label.control === triggerRef.current) return;
      closeMenu();
    }
    function handleReflow(event: Event) {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      if (!place()) closeMenu();
    }
    function handleBlur() {
      closeMenu();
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
  }, [open, place, closeMenu]);

  useEffect(() => () => window.clearTimeout(typeahead.current.timer), []);

  function handleTypeahead(char: string) {
    const state = typeahead.current;
    window.clearTimeout(state.timer);
    state.query += char;
    state.timer = window.setTimeout(() => {
      state.query = "";
    }, TYPEAHEAD_RESET_MS);
    const from = open ? active : selectedIndex;
    const match = typeaheadIndex(
      options.map((option) => option.label),
      state.query,
      from,
    );
    if (match < 0) return;
    if (open) setActive(match);
    else openMenu(match);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const last = options.length - 1;
    if (!open) {
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp":
        case "Enter":
        case " ":
          event.preventDefault();
          openMenu(selectedIndex >= 0 ? selectedIndex : 0);
          return;
        case "Home":
          event.preventDefault();
          openMenu(0);
          return;
        case "End":
          event.preventDefault();
          openMenu(last);
          return;
      }
    } else {
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          if (event.altKey) commit(active);
          else setActive((current) => Math.min(current + 1, last));
          return;
        case "ArrowUp":
          event.preventDefault();
          if (event.altKey) commit(active);
          else setActive((current) => Math.max(current - 1, 0));
          return;
        case "Home":
          event.preventDefault();
          setActive(0);
          return;
        case "End":
          event.preventDefault();
          setActive(last);
          return;
        case "PageDown":
          event.preventDefault();
          setActive((current) => Math.min(current + PAGE_STEP, last));
          return;
        case "PageUp":
          event.preventDefault();
          setActive((current) => Math.max(current - PAGE_STEP, 0));
          return;
        case "Enter":
          event.preventDefault();
          commit(active);
          return;
        case " ":
          event.preventDefault();
          // Space mid-word is part of the type-ahead query.
          if (typeahead.current.query) handleTypeahead(" ");
          else commit(active);
          return;
        case "Escape":
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
          return;
        case "Tab":
          closeMenu();
          return;
      }
    }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      handleTypeahead(event.key);
    }
  }

  const labelledByIds = labelledBy ? `${labelledBy} ${baseId}` : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        id={baseId}
        type="button"
        role="combobox"
        className={`select-trigger${size === "sm" ? " select-trigger--sm" : ""}${open ? " is-open" : ""}${
          open && position?.placement === "above" ? " is-above" : ""
        }${className ? ` ${className}` : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-labelledby={labelledByIds}
        aria-label={labelledBy ? undefined : ariaLabel}
        disabled={disabled}
        onClick={() => (open ? closeMenu() : openMenu(selectedIndex >= 0 ? selectedIndex : 0))}
        onKeyDown={handleKeyDown}
        onBlur={closeMenu}
      >
        <span className="select-value">
          <span className="select-value-current">{selected?.label ?? ""}</span>
          {/* Like a native select, the trigger is as wide as its widest
              option, so it doesn't change width with the value. */}
          <span className="select-value-sizers" aria-hidden="true">
            {options.map((option) => (
              <span key={option.value} className="select-value-sizer">
                {option.label}
              </span>
            ))}
          </span>
        </span>
        <span className="select-chevron" aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={listId}
              role="listbox"
              aria-labelledby={labelledBy}
              aria-label={labelledBy ? undefined : ariaLabel}
              className={`select-menu is-${position?.placement ?? "below"}${size === "sm" ? " select-menu--sm" : ""}`}
              style={{
                top: position?.top ?? 0,
                left: position?.left ?? 0,
                minWidth: position?.minWidth,
                maxHeight: position?.maxHeight ?? MENU_MAX_HEIGHT_PX,
                visibility: position ? "visible" : "hidden",
              }}
              // Keep focus on the trigger: a click in the menu must not blur it.
              onMouseDown={(event) => event.preventDefault()}
              onClick={stopPropagation}
              onPointerDown={stopPropagation}
            >
              {options.map((option, index) => (
                <Fragment key={option.value}>
                  {option.dividerBefore && index > 0 ? <div className="select-divider" role="separator" /> : null}
                  <div
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === selectedIndex}
                    className={`select-option${index === active ? " is-active" : ""}`}
                    onPointerMove={() => setActive(index)}
                    onClick={() => commit(index)}
                  >
                    <span className="select-option-label">{option.label}</span>
                    {index === selectedIndex ? <CheckIcon /> : null}
                  </div>
                </Fragment>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function stopPropagation(event: SyntheticEvent) {
  // The menu renders in a portal, but React still bubbles its events to the
  // trigger's ancestors (a clickable table row, a <label>).
  event.stopPropagation();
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
