import { useLayoutEffect, useRef, type RefObject } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/** Scroll offset of each history entry, by `location.key`. */
const positions = new Map<string, number>();

/** How long a page gets to reach its full height after Back or Forward. */
const SETTLE_MS = 5000;

const USER_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Scrolls the app's content pane on navigation: a new page starts at the top,
 * and Back or Forward returns to where that history entry was left. Query-only
 * changes (filters, sorts, tabs) update the page in place, so they keep the
 * position.
 */
export function useScrollRestoration(scrollRef: RefObject<HTMLElement>) {
  const { key, pathname } = useLocation();
  const navigationType = useNavigationType();
  const previousPathnameRef = useRef(pathname);
  // Tracked from scroll events. By the time a navigation runs any effect, the
  // next page is in the DOM and the browser may have clamped scrollTop to it.
  const topRef = useRef(0);
  const trackTopRef = useRef<() => void>();

  // WebKit can navigate before it sends the last scroll event. The old page is
  // still in the DOM during this render, so the position can be read once more.
  const renderedKeyRef = useRef(key);
  if (renderedKeyRef.current !== key) {
    renderedKeyRef.current = key;
    trackTopRef.current?.();
  }

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const samePage = previousPathnameRef.current === pathname;
    previousPathnameRef.current = pathname;

    let stopRestoring: (() => void) | undefined;
    if (navigationType === "POP") {
      const target = positions.get(key) ?? 0;
      topRef.current = target;
      scroller.scrollTop = target;
      if (target > 0) {
        stopRestoring = holdScrollTop(scroller, target, () => {
          stopRestoring = undefined;
          topRef.current = scroller.scrollTop;
        });
      }
    } else if (!samePage) {
      topRef.current = 0;
      scroller.scrollTop = 0;
    }

    const trackTop = () => {
      // While restoring, a lower value only means the page is still short.
      if (!stopRestoring) topRef.current = scroller.scrollTop;
    };
    scroller.addEventListener("scroll", trackTop, { passive: true });
    trackTopRef.current = trackTop;
    return () => {
      scroller.removeEventListener("scroll", trackTop);
      stopRestoring?.();
      positions.set(key, topRef.current);
    };
  }, [key, navigationType, pathname, scrollRef]);
}

/**
 * Reapplies `top` as the page grows, because a page that is still loading is
 * too short to scroll that far. Ends on the first user input or after
 * SETTLE_MS, and then calls `onSettled`. Returns a cancel function.
 */
function holdScrollTop(scroller: HTMLElement, top: number, onSettled: () => void): () => void {
  const observer = new ResizeObserver(() => {
    scroller.scrollTop = top;
  });
  if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);

  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    for (const name of USER_INPUT_EVENTS) window.removeEventListener(name, settle, true);
  };
  const settle = () => {
    stop();
    onSettled();
  };
  const timer = window.setTimeout(settle, SETTLE_MS);
  for (const name of USER_INPUT_EVENTS) window.addEventListener(name, settle, { capture: true, passive: true });
  return stop;
}
