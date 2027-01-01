import { useLayoutEffect, useState, type RefObject } from "react";

// Leaves out a ScrollRegion, whose keys scroll its own box rather than the one around it.
const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"], [role="group"])';

function needsTabStop(element: HTMLElement): boolean {
  const scrolls =
    element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth;
  return scrolls && !element.querySelector(FOCUSABLE);
}

/**
 * Whether a scrolling element has to be a tab stop itself, because its content
 * overflows and nothing in it takes focus. Without one, WebKit leaves the
 * keyboard no way to scroll it. Give the element a role and a name as well.
 */
export function useScrollTabStop(ref: RefObject<HTMLElement | null>): boolean {
  const [needed, setNeeded] = useState(false);

  // Observes again after every render, so that added children count. An
  // observer also reports once at the start, after layout.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setNeeded(needsTabStop(element)));
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  });

  return needed;
}
