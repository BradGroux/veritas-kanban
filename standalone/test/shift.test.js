import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { start, signup, synced } from "./support.js";
for (const width of [320, 1440])
  test(
    "Home handoff verifies the shift and authorized work before copying at " +
      width,
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        permissions: ["clipboard-read", "clipboard-write"],
      });
      page.setDefaultTimeout(6500);
      page.on("pageerror", (e) => console.error(e.message));
      await signup(page, host.url);
      await page.evaluate((dark) => {
        go("mine", 3);
        db.dark = dark;
        db.projects.push("Hidden project");
        for (let i = 0; i < 6; i++)
          db.tasks.push({
            id: i + 1,
            p: i === 5 ? 1 : 0,
            title: [
              "Review copy",
              "Confirm dates",
              "Send invitations",
              "Publish page",
              "Draft later",
              "Hidden",
            ][i],
            owner: me,
            reviewer: -1,
            s: [2, 0, 1, 3, 0, 1][i],
            block: i === 1 ? "Waiting for venue" : "",
            date: "",
            minutes: 0,
            bin: "",
            checks: [],
            type: 0,
            events: [],
          });
        commit();
      }, width === 320);
      await synced(page);
      await page.evaluate(() => {
        db.archived = [1];
        commit();
      });
      await synced(page);
      const fixed = await page.evaluate(async () => {
        const { rows } = await api("activity", {});
        const at = rows.find((r) => r.task === 4).at;
        return [
          (await shiftSummary(at, at + 1)).text,
          (await shiftSummary(at - 1, at)).text,
        ];
      });
      assert.match(fixed[0], /Completed during shift \(1\)/);
      assert.match(fixed[1], /Completed during shift \(0\)/);
      // Filter only the handoff reads. Background refreshes also use /api/state.
      const limited = await page.evaluate(async () => {
        const read = latestWorkspace;
        latestWorkspace = async () => {
          const state = await read();
          state.shared.tasks = state.shared.tasks.filter(
            (t) => t.id !== 4 && t.id !== 1,
          );
          return state;
        };
        try {
          return (await shiftSummary(0, Date.now() + 60000)).text;
        } finally {
          latestWorkspace = read;
        }
      });
      assert.doesNotMatch(limited, /Review copy|Publish page/);
      assert.match(limited, /Outstanding decisions \(1\)/);
      await page.press('[data-a="shift"]', "Enter");
      const copy = page.locator(".shift .primary");
      await page.waitForSelector(".shift .primary:enabled");
      const preview = await page.innerText(".shift-preview");
      assert.match(preview, /Outstanding decisions \(2\)/);
      assert.match(preview, /Active work \(1\)/);
      assert.doesNotMatch(preview, /Hidden|Draft later/);
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: {
                type: "tag",
                values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
              },
            })
          ).violations.map((v) => [v.id, v.nodes[0].target]),
        ),
        [],
      );
      assert.ok(
        await page.evaluate(
          () => $(".shift").scrollWidth <= $(".shift").clientWidth,
        ),
      );
      if (process.env.SHIFT_DIR) {
        await mkdir(process.env.SHIFT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.SHIFT_DIR, width + ".png"),
        });
      }
      await page.evaluate(async () => {
        window.copied = [];
        navigator.clipboard.writeText = async (s) => copied.push(s);
        db.tasks[0].title = "Revised copy";
        save();
      });
      await synced(page);
      await copy.click();
      await page.waitForSelector(".shift [role=status]:text('Work changed')");
      assert.equal(await page.evaluate(() => copied.length), 0);
      await copy.click();
      await page.waitForSelector(".shift [role=status]:text('copied')");
      const text = await page.evaluate(() => copied[0]);
      assert.match(text, /Revised copy/);
      assert.match(text, /#task\/1\?tab=handoff/);
      assert.doesNotMatch(text, /Hidden/);
      if (width === 1440) {
        await page.locator(".shift summary").first().click();
        await page.locator(".shift details[open] a").last().click();
        await page.waitForSelector("[data-a=copyBrief]");
        assert.equal(await page.evaluate(() => taskSection), "Handoff");
        return;
      }
      await page.click("[data-board-chat]");
      await page.waitForSelector(".chat-panel");
      assert.equal(await page.evaluate(() => roomOpen), true);
      assert.doesNotMatch(await page.innerText(".chat-panel"), /Revised copy/);
    },
  );
