import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, synced } from "./support.js";

test("Minimized chat never covers the workspace, including beside the Mac inspector", async t => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await page.click('[data-a="go:settings"]:visible');
  await page.click("header .chat-launch");
  for (const width of [320, 550, 551, 640, 641, 783, 1180, 1440]) {
    await page.setViewportSize({ width, height: 708 });
    const gaps = await page.evaluate(() => {
      const panel = document.querySelector(".chat-panel");
      const rect = panel.getBoundingClientRect();
      const head = panel.querySelector(".chat-head").getBoundingClientRect();
      return [
        head.left - rect.left - panel.clientLeft,
        rect.right - head.right,
        head.bottom - document.querySelector("main header").getBoundingClientRect().bottom,
      ];
    });
    assert.deepEqual(gaps, [0, 0, 0], "Chat divider at " + width);
  }
  await page.fill(".chat-panel textarea", "Keep this draft");
  await page.click('[data-a="chatMini"]');
  for (const width of [320, 323, 390, 640, 641, 768, 783, 1000, 1001, 1180, 1440]) {
    await page.setViewportSize({ width, height: width === 783 ? 708 : 480 });
    const errors = await page.evaluate(() => {
      const chip = document.querySelector(".chat-mini");
      if (!chip?.closest("header")) return ["Chat left the header"];
      const collisions = new Set();
      for (const y of [0, 120, document.body.scrollHeight / 2, document.body.scrollHeight]) {
        scrollTo(0, y);
        for (const el of document.querySelectorAll("main button, main input, main select")) {
          const box = el.getBoundingClientRect();
          if (!box.width || !box.height || chip === el) continue;
          const mini = chip.getBoundingClientRect();
          if (mini.left < box.right && mini.right > box.left &&
              mini.top < box.bottom && mini.bottom > box.top) {
            collisions.add(el.getAttribute("aria-label") || el.innerText || el.tagName);
          }
        }
      }
      scrollTo(0, 0);
      return [...collisions];
    });
    assert.deepEqual(errors, [], String(width));
  }
  await page.click("[data-a=chatResume]");
  assert.equal(await page.inputValue(".chat-panel textarea"), "Keep this draft");
});
