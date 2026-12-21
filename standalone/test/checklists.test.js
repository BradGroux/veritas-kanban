import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { start, launch, synced, signup } from "./support.js";
import { validateArchive } from "../public/archive.js";
test("A new task cannot be added to an archived project", () => {
  assert.match(
    validateArchive({ tasks: [] }, { archived: [1], tasks: [{ id: 1, p: 1 }] }),
    /active destination/,
  );
});
for (const personal of [false, true])
  test(
    "Editable checklist copies, destination and cancel on " +
      (personal ? "phone" : "desktop"),
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1440, height: 900 },
        colorScheme: personal ? "dark" : "light",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      page.setDefaultTimeout(4000);
      if (personal) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      const press = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .press("Enter");
      await press("browseTemplates");
      const pick = page.locator("[data-templates]");
      const steps = page.locator(".screen [name=text]");
      const title = page.locator(".screen [name=title]");
      await pick.selectOption({ label: "Bug report" });
      await page.locator(".step-value").first().fill("Cancelled checklist");
      await press("close");
      await synced(page);
      await press("new");
      assert.equal(await steps.inputValue(), "");
      assert.equal(await title.inputValue(), "");
      await title.fill("My draft");
      await synced(page);
      await pick.focus();
      await pick.selectOption({ label: "Release review" });
      await title.fill("Discard this");
      await press("close");
      await synced(page);
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await page.evaluate(() => {
        db.projects.push("Other");
        commit();
      });
      await synced(page);
      const before = await page.evaluate(() => db.templates);
      for (const i of [1, 2]) {
        await page.evaluate(() => action("new"));
        assert.equal(await title.inputValue(), "My draft");
        await pick.focus();
        await pick.selectOption({ label: "Design review" });
        await page.selectOption("[name=projectId]", "1");
        await page.selectOption("[name=column]", "1");
        const initial = await steps.inputValue();
        assert.match(initial, /keyboard/);
        await title.fill("Design " + i);
        await page.click(".add-step");
        await page
          .locator(".step-value")
          .last()
          .fill("Proof " + i);
        if (i === 1) {
          await pick.scrollIntoViewIfNeeded();
          if (personal)
            assert.equal(
              (await pick.boundingBox()).width,
              (await page.locator("[name=projectId]").boundingBox()).width,
            );
          assert.ok(
            await page.evaluate(
              () =>
                document.querySelector(".task-actions").getBoundingClientRect()
                  .top >=
                document.querySelector(".step-list").getBoundingClientRect()
                  .bottom,
            ),
          );
          assert.equal(
            await page.locator("select[name=kind] option:checked").innerText(),
            "Design",
          );
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
          if (process.env.CHECKLIST_DIR) {
            await mkdir(process.env.CHECKLIST_DIR, { recursive: true });
            await page.screenshot({
              fullPage: true,
              path:
                process.env.CHECKLIST_DIR +
                "/" +
                (personal ? "phone" : "desktop") +
                ".png",
            });
          }
          await page.evaluate(
            await readFile("node_modules/axe-core/axe.min.js", "utf8"),
          );
          assert.deepEqual(
            await page.evaluate(async () =>
              (
                await axe.run(document, {
                  runOnly: {
                    type: "tag",
                    values: [
                      "wcag2a",
                      "wcag2aa",
                      "wcag21a",
                      "wcag21aa",
                      "wcag22aa",
                    ],
                  },
                })
              ).violations.map((v) => v.id),
            ),
            [],
          );
        }
        await page.locator(".screen .primary").press("Enter");
        await synced(page);
        const item = await page.evaluate(() => task());
        assert.equal(item.s, 1);
        assert.equal(item.p, 1);
        assert.equal(item.procedure, undefined);
        assert.equal(item.checks.length, 4);
        assert.equal(item.checks.at(-1)[0], "Proof " + i);
        if (i === 1) {
          await page.locator(".check-line input").first().press("Space");
          await synced(page);
        }
      }
      const result = await page.evaluate(() => db);
      assert.equal(result.tasks.length, 2);
      assert.equal(result.tasks[0].checks[0][1], false);
      assert.equal(result.tasks[1].checks[0][1], true);
      assert.deepEqual(result.templates, before);
      await page.evaluate(() => {
        db.archived = [0];
        db.templates.push(["Closed", "Check", { projectId: 0 }]);
        action("use:4");
      });
      assert.equal(await page.inputValue("[name=projectId]"), "");
      await page.click(".screen .primary");
      assert.equal(await page.evaluate(() => db.tasks.length), 2);
    },
  );

test("New task builds, drags, reopens and submits ordered checklist rows", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(server.url + "/?personal");
  await page.waitForSelector("header");
  await page.keyboard.press("n");
  const rows = page.locator(".step-value");
  const order = () => rows.evaluateAll((items) => items.map((i) => i.value));
  await page.fill(".compose-title", "Plan launch");
  await rows.first().focus();
  await rows.first().evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "Check\nDraft\nReview");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.deepEqual(await order(), ["Check", "Draft", "Review"]);
  const grips = page.locator(".step-grip");
  await grips
    .first()
    .dragTo(grips.last(), { targetPosition: { x: 12, y: 31 } });
  assert.deepEqual(await order(), ["Draft", "Review", "Check"]);
  await grips.last().click();
  await page.selectOption(".step-list select", "1");
  assert.deepEqual(await order(), ["Draft", "Check", "Review"]);
  await rows.last().press("Enter");
  await rows.last().fill("Ignore");
  await page.locator(".step-remove").last().click();
  await synced(page);
  await page.reload();
  await page.waitForSelector("header");
  await rows.first().waitFor();
  assert.ok(await rows.last().evaluate(el => el === document.activeElement));
  assert.deepEqual(await order(), ["Draft", "Check", "Review"]);
  await page.click(".task-actions .primary");
  await synced(page);
  assert.deepEqual(await page.evaluate(() => task().checks), [
    ["Draft", false],
    ["Check", false],
    ["Review", false],
  ]);
});
