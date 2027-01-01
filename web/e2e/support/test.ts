import { test as base, expect, type Page } from "@playwright/test";

import { startServer, type PonderServer, type ServerOptions } from "./server";

type Options = {
  /** How this test's server starts. Override with `test.use({ serverOptions: … })`. */
  serverOptions: Partial<ServerOptions>;
  /** Matches console errors a test provokes on purpose. */
  allowedErrors: RegExp | undefined;
};

type Fixtures = {
  server: PonderServer;
};

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// The API answers 404 for a primer or review nobody has generated yet, and the
// browser logs every 404.
const EXPECTED_404 = /status of 404 .*\/api\/(decks\/\d+\/primer|matches\/\d+\/review\?game=\d+)\)$/;

// WebKit logs this when leaving a page cuts off one of its requests. Access
// control can't really block a request to the page's own server, and requests
// that fail for another reason log something else. Playwright takes the text
// up to the first colon, in "http:", for the error's name.
const CUT_OFF_REQUEST = /^uncaught: \/127\.0\.0\.1:\d+\/\S* due to access control checks\.$/;

export const test = base.extend<Options & Fixtures>({
  serverOptions: [{}, { option: true }],
  allowedErrors: [undefined, { option: true }],

  server: async ({ serverOptions }, use) => {
    const server = await startServer({ scenario: "base", ...serverOptions });
    await use(server);
    await server.stop();
  },

  baseURL: async ({ server }, use) => use(server.baseURL),

  context: async ({ context, server }, use) => {
    // Playwright runs the most recently added matching route first, so tests
    // can still stub individual API calls over these.
    await context.route((url) => url.origin !== server.baseURL, (route) => {
      if (route.request().resourceType() === "image") return route.fulfill({ contentType: "image/png", body: PIXEL });
      return route.abort("blockedbyclient");
    });
    // The desktop app serves this script; `ponder serve` doesn't have it.
    await context.route("**/wails/runtime.js", (route) => route.fulfill({ contentType: "text/javascript", body: "" }));
    // The one check that looks outside HOME is whether Arena is installed, and
    // launching it would open the real game.
    await context.route("**/api/runtime/arena", (route) =>
      route.fulfill({ json: { installed: true, appPath: "/Applications/MTGA.app", canLaunch: true } }),
    );
    await context.route("**/api/runtime/arena/launch", (route) =>
      route.fulfill({ json: { installed: true, appPath: "/Applications/MTGA.app", canLaunch: true, running: true } }),
    );
    await use(context);
    // A refetch can still be inside a test's stub, which fails once the context closes.
    await Promise.all(context.pages().map((page) => page.unrouteAll({ behavior: "ignoreErrors" })));
  },

  // Any uncaught exception or console error fails the test that caused it.
  page: async ({ page, allowedErrors }, use) => {
    const errors: string[] = [];
    const record = (message: string) => {
      if (!EXPECTED_404.test(message) && !CUT_OFF_REQUEST.test(message) && !allowedErrors?.test(message)) errors.push(message);
    };
    page.on("pageerror", (error) => record(`uncaught: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") record(`console: ${message.text()} (${message.location().url})`);
    });
    await use(page);
    expect(errors, "browser errors during the test").toEqual([]);
  },
});

export { expect, type Page };
