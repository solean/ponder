import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

function scrollContainerOf(element: HTMLElement): HTMLElement {
  let ancestor = element.parentElement;
  while (ancestor && ancestor !== document.body) {
    const overflowY = window.getComputedStyle(ancestor).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return ancestor;
    ancestor = ancestor.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/* Padding, borders and margins between the element's bottom edge and the end
   of the scroll container's content, and whether anything else follows. */
function spaceAfter(element: HTMLElement, scroller: HTMLElement): { px: number; hasContent: boolean } {
  let px = 0;
  let hasContent = false;
  let node: HTMLElement | null = element;
  while (node && node !== scroller && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    px += parseFloat(style.marginBottom) || 0;
    if (node !== element) {
      px += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    }
    for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      const position = window.getComputedStyle(sibling).position;
      if (position !== "absolute" && position !== "fixed" && sibling.getBoundingClientRect().height > 0) {
        hasContent = true;
      }
    }
    node = node.parentElement;
  }
  if (scroller !== document.documentElement) {
    px += parseFloat(window.getComputedStyle(scroller).paddingBottom) || 0;
  }
  return { px, hasContent };
}

/**
 * Height that lets an element end exactly where its scroll container's view
 * ends, so the page around it does not scroll. Measured from where the element
 * starts and how much padding follows it, so content above it (headers, a
 * sideboard strip) is accounted for and no hard-coded offset goes stale. When
 * real content follows the element it ends `bottomGap` above the fold
 * instead. Falls back to `min` on short windows.
 */
export function useFitToViewport(
  ref: RefObject<HTMLElement | null>,
  { bottomGap = 16, min = 520, enabled = true }: { bottomGap?: number; min?: number; enabled?: boolean } = {},
): number | null {
  const [height, setHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!enabled) {
      setHeight(null);
      return;
    }
    const element = ref.current;
    if (!element || typeof window === "undefined") return;
    const scroller = scrollContainerOf(element);
    const isDocument = scroller === document.scrollingElement || scroller === document.documentElement;
    const measure = () => {
      const viewTop = isDocument ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
      const viewHeight = isDocument ? window.innerHeight : scroller.clientHeight;
      const top = element.getBoundingClientRect().top - viewTop + scroller.scrollTop;
      const after = spaceAfter(element, scroller);
      // More than padding and margins after the element means other content
      // follows, which may scroll into view as usual.
      const below = after.hasContent ? bottomGap : after.px;
      const next = Math.max(min, Math.floor(viewHeight - top - below));
      setHeight((current) => (current === next ? current : next));
    };
    // Both run before the browser paints, so the fallback height never shows.
    const remeasure = () => flushSync(measure);
    measure();
    window.addEventListener("resize", remeasure);
    // Anything above the element that changes height (a sideboard strip
    // appearing, header wrapping) moves its top edge.
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(remeasure) : null;
    observer?.observe(scroller);
    let ancestor: HTMLElement | null = element.parentElement;
    while (ancestor && observer) {
      for (const sibling of Array.from(ancestor.children)) {
        if (sibling !== element && !sibling.contains(element)) observer.observe(sibling);
      }
      if (ancestor === document.body) break;
      ancestor = ancestor.parentElement;
    }
    return () => {
      window.removeEventListener("resize", remeasure);
      observer?.disconnect();
    };
  }, [ref, bottomGap, min, enabled]);

  return height;
}
