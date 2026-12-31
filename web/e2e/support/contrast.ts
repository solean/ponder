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

    /** Lowest contrast of the last element's text, painting the chain from the page up. */
    const paint = (chain: CSSStyleDeclaration[], backdrop: Color): { text: Color; ground: Color }[] => {
      const [style, ...rest] = chain;
      // Background layers are listed top first. Only the darkest and lightest
      // result of each can be the worst one, so the rest are dropped.
      const layers = style.backgroundImage.split(/,\s*(?=[a-z-]*gradient\(|url\()/).filter((layer) => layer.includes("gradient("));
      let grounds = [over(parse(style.backgroundColor), backdrop)];
      for (const layer of layers.reverse()) {
        const stops = (layer.match(COLOR) ?? []).map(parse);
        const painted = grounds.flatMap((ground) => stops.map((stop) => over(stop, ground)));
        painted.sort((a, b) => luminance(a) - luminance(b));
        if (painted.length > 0) grounds = [painted[0], painted[painted.length - 1]];
      }
      const opacity = Number(style.opacity);
      return grounds
        .flatMap((ground) => (rest.length > 0 ? paint(rest, ground) : [{ text: over(parse(style.color), ground), ground }]))
        .map(({ text, ground }) => ({ text: mix(backdrop, text, opacity), ground: mix(backdrop, ground, opacity) }));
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

      const chain: CSSStyleDeclaration[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) chain.unshift(getComputedStyle(node));
      const style = chain[chain.length - 1];
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const worst = Math.min(...paint(chain, [255, 255, 255, 1]).map(({ text, ground }) => ratio(text, ground)));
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
