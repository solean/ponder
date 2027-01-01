import type { Page } from "@playwright/test";

const MIN_SIZE = 24;

/**
 * Controls on screen that fail WCAG 2.5.8 (Target Size, minimum): neither a
 * 24 × 24 CSS px target nor clear of every other target by a 24px circle.
 * Targets are hit-tested, so padding drawn by a pseudo-element counts and an
 * area covered by another control doesn't.
 */
export async function unreachableTargets(page: Page): Promise<string[]> {
  return page.evaluate((size) => {
    const targets = [
      ...document.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input, select, textarea, [role=combobox], [role=slider]"),
    ].flatMap((control) => {
      // A checkbox's label is part of its target.
      const element = control.closest("label") ?? control;
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const isHit = (px: number, py: number) => element.contains(document.elementFromPoint(px, py));
      // Scrolled out of view, or hidden.
      if (box.width === 0 || !isHit(x, y)) return [];
      const reach = size / 2 - 0.5;
      const large = [-reach, reach].every((dx) => [-reach, reach].every((dy) => isHit(x + dx, y + dy)));
      return [{ element, box, x, y, large }];
    });

    return targets
      .filter(({ large }) => !large)
      .flatMap((target) => {
        const neighbor = targets.find(({ element, box, x, y, large }) => {
          if (element.contains(target.element) || target.element.contains(element)) return false;
          const dx = Math.max(box.left - target.x, 0, target.x - box.right);
          const dy = Math.max(box.top - target.y, 0, target.y - box.bottom);
          return Math.hypot(dx, dy) < size / 2 || (!large && Math.hypot(x - target.x, y - target.y) < size);
        });
        const name = ({ element }: { element: HTMLElement }) =>
          `${element.className || element.tagName} "${element.getAttribute("aria-label") ?? element.innerText}"`;
        return neighbor ? [`${name(target)} is too close to ${name(neighbor)}`] : [];
      });
  }, MIN_SIZE);
}
