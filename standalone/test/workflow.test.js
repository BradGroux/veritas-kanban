import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { start, signup, synced } from "./support.js";
import { transition, progress, workflowError } from "../public/workflow.js";
test("Stopped steps require an explicit transition from the correct actor", () => {
  const task = {
    procedure: { steps: ["Build", "Ship"] },
    checks: [
      ["Build", true],
      ["Ship", false],
    ],
    events: [],
    s: 1,
  };
  assert.deepEqual(
    progress(task).steps.map((s) => s.status),
    ["Completed", "Running"],
  );
  const next = structuredClone(task);
  assert.equal(transition(next, "step-failed", "", 0, "today"), false);
  transition(next, "step-failed", "No build", 0, "today");
  assert.equal(workflowError(task, next, 0), undefined);
  assert.ok(workflowError(task, next, 1));
  for (const patch of [
    { block: "" },
    { s: 2 },
    { checks: [] },
    { events: [] },
  ]) {
    assert.ok(workflowError(next, { ...next, ...patch }, 0));
  }
  assert.ok(!transition(next, "work-resumed", "", 0, "today"));
});
for (const personal of [false, true])
  test(
    personal ? "Release workflow on phone" : "Design workflow on desktop",
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await browserFor(t);
      const context = await browser.newContext({
        viewport: { width: personal ? 320 : 1280, height: 900 },
        colorScheme: personal ? "dark" : "light",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(3500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (r.url().includes("/api/agent")) errors.push(r.url());
      });
      t.after(() => assert.deepEqual(errors, []));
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
      const submit = async () => {
        await page.click(".screen button.primary, .task-editor button.primary");
        await synced(page);
      };
      await page.evaluate(() => go("library", 1));
      await press("newSop");
      await press("catalog");
      await press("starter:" + (personal ? 2 : 1));
      await submit();
      await press("startSop:3");
      await submit();
      await page.evaluate(() => openTask(db.tasks[0].id));
      const read = () => page.evaluate(() => task());
      const before = await read();
      await press("section:Workflow");
      assert.deepEqual(await read(), before);
      const control = async (a) => {
        await page.locator(".workflow summary").press("Enter");
        await press(a);
        await synced(page);
      };
      await control("reopen");
      const started = await page.innerText(".workflow");
      assert.match(started, /Running/);
      assert.match(started, /Waiting/);
      await press("section:Plan");
      await page.locator(".check-line input").first().press("Space");
      await synced(page);
      await press("section:Workflow");
      await control("workflow:step-failed");
      await page.fill(".task-editor [name=title]", "Missing sign-off");
      await submit();
      assert.match(await page.innerText(".workflow"), /Completed[\s\S]*Failed/);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.locator(".workflow").scrollIntoViewIfNeeded();
      if (process.env.WORKFLOW_DIR) {
        await mkdir(process.env.WORKFLOW_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.WORKFLOW_DIR +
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
      await control("workflow:step-retried");
      await control("workflow:work-cancelled");
      await page.fill(".task-editor [name=title]", "Schedule changed");
      await submit();
      assert.match(await page.innerText(".workflow"), /Cancelled/);
      await control("workflow:work-resumed");
      await press("section:Plan");
      const remaining = page.locator(".check-line input:not(:checked)");
      for (let n = await remaining.count(); n > 0; n--) {
        await remaining.first().press("Space");
        await synced(page);
      }
      await press("section:Workflow");
      await press("review");
      await synced(page);
      const pending = await read();
      const gate = page.locator(".workflow");
      const plan = gate.locator('[data-a="section:Plan"]');
      assert.match(await plan.innerText(), new RegExp("VK-" + pending.id + " · Plan"));
      await plan.press("Enter");
      assert.equal(await page.locator(".check-line").count(), pending.checks.length);
      await press("section:Workflow");
      await gate.locator('[data-a="section:Results"]').press("Enter");
      assert.equal(await page.getByRole("heading", { name: "Approval evidence" }).count(), 1);
      assert.deepEqual(await read(), pending);
      await press("taskSections");
      await press("section:Workflow");
      await gate.locator('[data-a="revise"]').press("Enter");
      await page.fill(".screen textarea", "Include the notes");
      await submit();
      assert.match(await page.innerText(".workflow"), /Changes requested/);
      await press("review");
      await synced(page);
      if (!personal) {
        const other = await page.context().newPage();
        other.setDefaultTimeout(5000);
        await other.goto(server.url + "/#task/" + before.id + "?tab=workflow");
        await other.locator(".workflow summary").press("Enter");
        await other.locator('[data-a="workflow:work-cancelled"]').press("Enter");
        await other.fill(".task-editor [name=title]", "Stop rollout");
        await gate.locator('[data-a="approve"]').press("Enter");
        await page.route("**/api/save", async route => {
          await other.click(".task-editor button.primary");
          await synced(other);
          await route.continue();
        }, { times: 1 });
        const saved = page.waitForResponse("**/api/save");
        await page.click(".screen button.primary");
        assert.equal((await saved).status(), 409);
        await page.reload();
        await page.waitForSelector("header");
        await page.evaluate(id => openTask(id), before.id);
        await press("section:Workflow");
        assert.match(await gate.innerText(), /Cancelled/);
        assert.equal(await gate.locator('[data-a="approve"]').count(), 0);
        assert.equal((await read()).s, 2);
        await other.close();
        await control("workflow:work-resumed");
      }
      await gate.locator('[data-a="approve"]').press("Enter");
      await submit();
      assert.equal((await read()).s, 3);
      await page.reload();
      await page.waitForSelector("header");
      await page.evaluate(() => openTask(db.tasks[0].id));
      await press("section:Workflow");
      assert.match(await page.innerText(".workflow"), /Approved/);
    },
  );
