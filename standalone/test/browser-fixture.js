import { after } from "node:test";
import { launch } from "./support.js";

// Node runs each test file in its own process. Share only the executable.
// Keep process restart tests and explicit WebKit runs on dedicated browsers.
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

function observe(context) {
  if (!process.env.VK_TEST_OBSERVE) return;
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "file:") process.emit("veritas:test-input", url);
    else if (url.hostname === "127.0.0.1" && /^\/[\w.-]*$/.test(url.pathname))
      process.emit("veritas:test-input", "public" + (url.pathname === "/" ? "/index.html" : url.pathname));
  });
}

export async function browserFor(t, webkit) {
  if (webkit) {
    const browser = await webkit.launch({ executablePath: process.env.TEST_WEBKIT });
    t.after(() => browser.close());
    return browser;
  }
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
      observe(context);
      return context;
    },
    async newPage(options) {
      // Preserve Playwright's one-context-per-page and page.close() semantics.
      const page = await browser.newPage(options);
      owned.add(page.context());
      observe(page.context());
      return page;
    },
  };
}
