import assert from "node:assert/strict";
import test from "node:test";
import { browserFor } from "./browser-fixture.js";

test("Browser reuse keeps separate profiles and cleans up only the owner's contexts", async (t) => {
  const outer = await browserFor(t);
  const other = await outer.newPage();
  const browser = other.context().browser();
  const url = "https://example.test/";
  await t.test("a nested owner can open a page and an explicit context", async (child) => {
    const inner = await browserFor(child);
    const page = await inner.newPage();
    const context = await inner.newContext();
    assert.equal(page.context().browser(), browser);
    assert.equal(context.browser(), browser);
    await context.addCookies([{ name: "fixture", value: "owned", url }]);
    assert.equal((await context.cookies(url)).length, 1);
    assert.deepEqual(await page.context().cookies(url), []);
    assert.deepEqual(await other.context().cookies(url), []);
  });
  assert.deepEqual(browser.contexts(), [other.context()]);
  await other.close();
  assert.equal(browser.contexts().length, 0);
});
