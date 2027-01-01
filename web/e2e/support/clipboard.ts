import type { Page } from "@playwright/test";

/**
 * Returns a function that reads the last text the loaded page asked to copy.
 * Reading it back from the clipboard needs permissions only Chromium has. The
 * app still does the real copy, so check that it says it worked.
 */
export async function recordCopies(page: Page): Promise<() => Promise<string>> {
  const copies = await page.evaluateHandle(() => {
    const copies: string[] = [];
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => {
      copies.push(text);
      return write(text);
    };
    return copies;
  });
  return () => copies.evaluate((copies) => copies.at(-1) ?? "");
}
