import { expect, type Locator, type Page } from "@playwright/test";

/** Local midnight this many days ago. The seed places matches the same way. */
export function daysAgo(count: number): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - count);
}

/** YYYY-MM-DD in local time, as date filters write it to the URL. */
export function dayKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * One of the app's Select controls. Some are named by their label alone and
 * some by label plus current value, so this matches on how the name starts.
 */
export function combobox(scope: Page | Locator, label: string): Locator {
  return scope.getByRole("combobox", { name: new RegExp(`^${label}`) });
}

/** Picks an option from one of the app's Select controls. */
export async function choose(scope: Page | Locator, label: string, option: string | RegExp): Promise<void> {
  const page = "page" in scope ? scope.page() : scope;
  const control = combobox(scope, label);
  await control.click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

/** Opens a section tab and returns its panel. */
export async function openTab(page: Page, name: string): Promise<Locator> {
  await page.getByRole("tab", { name, exact: true }).click();
  const panel = page.getByRole("tabpanel", { name, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

/** A stat tile, found by its caption. */
export function tile(scope: Page | Locator, caption: string): Locator {
  const page = "page" in scope ? scope.page() : scope;
  return scope.getByRole("article").filter({ has: page.getByText(caption, { exact: true }) });
}

/** The text of one table column, top to bottom. */
export async function columnTexts(table: Locator, column: number): Promise<string[]> {
  return table.locator("tbody tr").evaluateAll(
    (rows, index) => rows.map((row) => (row.children[index] as HTMLElement).innerText.replace(/\s+/g, " ").trim()),
    column,
  );
}

/**
 * Passes when at most one pixel is out of view. WebKit measures clipping in
 * whole pixels, so a row that fits exactly can miss a fraction of one.
 */
export async function expectFullyVisible(locator: Locator): Promise<void> {
  const height = await locator.evaluate((element) => element.getBoundingClientRect().height);
  await expect(locator).toBeInViewport({ ratio: 1 - 1 / height });
}
