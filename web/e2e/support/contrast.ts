import type { Page } from "@playwright/test";

export type TextContrast = {
  /** Tag and classes of the element holding the text. */
  element: string;
  text: string;
  ratio: number;
  /** WCAG AA: 4.5, or 3 for large text. */
  required: number;
};

/**
 * WCAG contrast of every piece of visible text matching `selector`, as
 * rendered: translucent colors and `opacity` are composited over the ancestors'
 * backgrounds, and a gradient counts as its least favorable color stop.
 * Disabled controls are exempt from WCAG, so they are left out.
 */
export async function textContrast(page: Page, selector = "body *"): Promise<TextContrast[]> {
  return page.evaluate((selector) => {
    type Color = [red: number, green: number, blue: number, alpha: number];

    const COLOR = /rgba?\([^)]*\)|color\(srgb [^)]*\)/g;
    const parse = (value: string): Color => {
      const [r, g, b, a = 1] = (value.replace("srgb", "").match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
      const scale = value.startsWith("color(") ? 255 : 1;
      return [r * scale, g * scale, b * scale, a];
    };
    const mix = (from: Color, to: Color, amount: number): Color => [
      from[0] + (to[0] - from[0]) * amount,
      from[1] + (to[1] - from[1]) * amount,
      from[2] + (to[2] - from[2]) * amount,
      1,
    ];
    const over = (top: Color, below: Color) => mix(below, top, top[3]);
    const luminance = (color: Color) => {
      const [r, g, b] = color.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: Color, b: Color) => {
      const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (light + 0.05) / (dark + 0.05);
    };

    /** What an element's text sits on, and how a color painted there ends up looking once faded by `opacity`. */
    type Surface = { ground: Color; seen: (color: Color) => Color };
    const surfaces = new Map<Element, Surface[]>();
    // Of all the possible grounds only the darkest and the lightest can be the
    // worst one, so the rest are dropped.
    const extremes = <T>(items: T[], color: (item: T) => Color) => {
      if (items.length < 2) return items;
      const sorted = items.sort((a, b) => luminance(color(a)) - luminance(color(b)));
      return [sorted[0], sorted[sorted.length - 1]];
    };
    const surfacesOf = (element: Element | null): Surface[] => {
      if (!element) return [{ ground: [255, 255, 255, 1], seen: (color) => color }];
      const known = surfaces.get(element);
      if (known) return known;
      const style = getComputedStyle(element);
      const background = parse(style.backgroundColor);
      const opacity = Number(style.opacity);
      // Background layers are listed top first.
      const gradients = style.backgroundImage
        .split(/,\s*(?=[a-z-]*gradient\(|url\()/)
        .filter((layer) => layer.includes("gradient("))
        .map((layer) => (layer.match(COLOR) ?? []).map(parse))
        .filter((stops) => stops.length > 0)
        .reverse();
      const painted = surfacesOf(element.parentElement).flatMap(({ ground: backdrop, seen }) => {
        let grounds = [over(background, backdrop)];
        for (const stops of gradients) {
          grounds = extremes(grounds.flatMap((ground) => stops.map((stop) => over(stop, ground))), (ground) => ground);
        }
        return grounds.map((ground) => ({
          ground,
          seen: opacity < 1 ? (color: Color) => seen(mix(backdrop, color, opacity)) : seen,
        }));
      });
      const result = extremes(painted, ({ ground, seen }) => seen(ground));
      surfaces.set(element, result);
      return result;
    };

    const results: TextContrast[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const text = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .filter(Boolean)
        .join(" ");
      const box = element.getBoundingClientRect();
      if (!text || box.width <= 1 || box.height <= 1) continue;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (element.closest(":disabled, [aria-disabled='true']")) continue;

      const style = getComputedStyle(element);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const color = parse(style.color);
      const worst = Math.min(...surfacesOf(element).map(({ ground, seen }) => ratio(seen(over(color, ground)), seen(ground))));
      results.push({
        element: [element.tagName.toLowerCase(), ...element.classList].join("."),
        text: text.slice(0, 40),
        ratio: Math.floor(worst * 100) / 100,
        required: large ? 3 : 4.5,
      });
    }
    return results;
  }, selector);
}
