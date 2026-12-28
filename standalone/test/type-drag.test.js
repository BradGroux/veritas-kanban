import test from "node:test";
import assert from "node:assert/strict";
import { start, launch, synced } from "./support.js";
for (const dark of [false, true])
  test("Type drag commits only on deliberate drop, dark=" + dark, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const p = await browser.newPage({
      viewport: { width: 1280, height: 1000 },
      colorScheme: dark ? "dark" : "light",
    });
    p.setDefaultTimeout(6000);
    await p.goto(host.url + "/?personal");
    await p.waitForSelector("header");
    await p.evaluate((d) => {
      if (isDark(db) !== d) action("theme");
      go("settings", 1);
    }, dark);
    await synced(p);
    await p.waitForSelector(dark ? "body.dark" : "body:not(.dark)");
    await p.evaluate(() => {
      commentDrafts.set(1, "Unposted");
      switchWorkspace();
    });
    await p.getByRole("button", { name: "Stay here" }).click();
    await p.waitForSelector("#comment-warning", { state: "detached" });
    await p.evaluate(() => switchWorkspace());
    await p.getByRole("button", { name: "Continue" }).click();
    await p.waitForSelector("dialog :is(a,input):focus");
    await p.keyboard.press("Escape");
    assert.equal(await p.evaluate(() => commentDrafts.get(1)), "Unposted");
    await p.click("[data-a=type]");
    const input = p.locator("#edit-type [name=title]");
    await input.fill(await p.evaluate(() => db.types[0]));
    await input.press("Enter");
    assert.equal(
      await input.evaluate((el) => el.validationMessage),
      "This type already exists.",
    );
    await input.fill("New name");
    assert.equal(await input.evaluate((el) => el.validationMessage), "");
    await input.press("Escape");
    await p.waitForSelector("#edit-type", { state: "detached" });
    const order = () => p.evaluate(() => typeOrder());
    const before = await order();
    for (const outcome of ["cancel", "lost", "drop"]) {
      const handles = p.locator("#type-list .grip");
      const a = await handles.first().boundingBox(),
        b = await handles.nth(2).boundingBox();
      await handles
        .first()
        .evaluate((el) =>
          el.addEventListener(
            "pointerdown",
            (e) => (el.dataset.drag = e.pointerId),
            { once: true },
          ),
        );
      await p.mouse.move(a.x + 10, a.y + 10);
      await p.mouse.down();
      await p.mouse.move(b.x + 10, b.y + 10, { steps: 6 });
      await p.waitForSelector("#type-list .moving");
      if (outcome === "lost")
        await handles
          .first()
          .evaluate((el) => el.releasePointerCapture(Number(el.dataset.drag)));
      if (outcome === "cancel")
        await handles
          .first()
          .evaluate((el) =>
            el.dispatchEvent(
              new PointerEvent("pointercancel", {
                pointerId: Number(el.dataset.drag),
                bubbles: true,
              }),
            ),
          );
      await p.mouse.up();
      await synced(p);
      const after = before.slice();
      if (outcome === "drop") after.splice(2, 0, after.shift());
      assert.deepEqual(await order(), after, outcome);
      assert.equal(await p.locator("#edit-type").count(), 0, outcome);
      assert.equal(
        await p.locator("#type-list :is(.moving,.before,.after)").count(),
        0,
      );
    }
  });
