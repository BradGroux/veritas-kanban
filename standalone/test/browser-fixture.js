import { after } from "node:test";
import { launch } from "./support.js";

// Node runs each test file in its own process. Share only the executable.
// Tests that exercise browser shutdown or choose an engine use launch directly.
let pending;
async function open() {
  const browser = await launch();
  browser.once("disconnected", () => {
    pending = undefined;
  });
  return browser;
}
after(async () => {
  const browser = await pending;
  await browser?.close();
});

export async function browserFor(t) {
  const browser = await (pending ??= open().catch((error) => {
    pending = undefined;
    throw error;
  }));
  const owned = new Set();
  t.after(() => Promise.all([...owned].map((context) => context.close())));
  return {
    async newContext(options) {
      const context = await browser.newContext(options);
      owned.add(context);
      return context;
    },
    async newPage(options) {
      // Preserve Playwright's one-context-per-page and page.close() semantics.
      const page = await browser.newPage(options);
      owned.add(page.context());
      return page;
    },
  };
}
