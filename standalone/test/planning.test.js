import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { start, synced, signup } from "./support.js";

for (const width of [320, 1440])
  test(
    "Plan once with a retained estimate and destination at " + width,
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width, height: 800 },
        colorScheme: width === 320 ? "dark" : "light",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      await signup(page, server.url);
      await page.evaluate(() => {
        db.systemTheme = true;
        db.projects.push("Publication");
        db.tasks.push({
          title: "Proofread",
          id: 1,
          p: 0,
          s: 0,
          type: 0,
          owner: -1,
          reviewer: -1,
          minutes: 0,
          bin: "backlog",
          points: 3,
          checks: [],
          date: "",
          desc: "",
          output: "",
          events: [[me, "Requested", now(), "activity"]],
          legacyId: "task_proof",
        });
        save();
        go("project", 2);
      });
      await synced(page);
      assert.match(await page.innerText(".backlog-row"), /3 points/);
      const type = await page.evaluate(() => db.types[db.tasks[0].type]);
      assert.ok(type);
      assert.equal(await page.innerText(".backlog-row .tag"), type);
      await page.focus('[data-a="planTask:1"]');
      await page.keyboard.press("Enter");
      await page.fill('[name="points"]', "5");
      await page.selectOption('[name="destination"]', "1");
      if (process.env.PLAN_DIR) {
        await mkdir(process.env.PLAN_DIR, { recursive: true });
        await page.screenshot({
          path: process.env.PLAN_DIR + "/planning-" + width + ".png",
        });
      }
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector("dialog").scrollWidth <=
            document.querySelector("dialog").clientWidth,
        ),
      );
      let sends = 0;
      await page.route("**/api/save", async (route) => {
        sends++;
        if (sends === 1)
          return route.fulfill({
            status: 403,
            json: { error: "Permission denied" },
          });
        if (sends === 2) {
          await route.fetch();
          return route.abort();
        }
        return route.continue();
      });
      await page.click("dialog .primary");
      await page.waitForSelector('dialog button:text("Retry")');
      assert.equal(await page.evaluate(() => db.tasks[0].bin), "backlog");
      assert.equal(await page.inputValue("[name=destination]"), "1");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () =>
          document.querySelector("dialog .primary")?.disabled === false &&
          document.querySelector("dialog [role=alert]").textContent !==
            "Permission denied",
      );
      await page.evaluate(() => {
        const f = document.querySelector("dialog form");
        f.requestSubmit();
        f.requestSubmit();
      });
      await page.waitForFunction(() => page === "task" && id === 1 && p === 1);
      await synced(page);
      assert.equal(sends, 3);
      await page.reload();
      await page.waitForSelector("header");
      const tasks = await page.evaluate(() => db.tasks);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].legacyId, "task_proof");
      assert.equal(tasks[0].p, 1);
      assert.equal(tasks[0].points, 5);
      assert.equal(await page.evaluate(() => db.types[task().type]), type);
      assert.equal(tasks[0].bin, "");
      assert.equal(tasks[0].events.length, 2);
    },
  );
