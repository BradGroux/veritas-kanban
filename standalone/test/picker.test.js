import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { start, signup, synced } from "./support.js";
import { assignmentError } from "../public/assignments.js";
test("Step assignments require an available adapter and respect holds", () => {
  const t = {
    id: 1,
    p: 0,
    s: 0,
    owner: -1,
    reviewer: -1,
    checks: [["Step", false, "Veritas"]],
  };
  const check = (engines = [], queue = {}, helperProfiles = []) =>
    assignmentError(
      undefined,
      { tasks: [t], helperProfiles },
      [],
      engines,
      { role: "owner" },
      queue,
    );
  assert.match(check(), /step helper/);
  assert.match(check(["Veritas"], { full: true }), /step helper/);
  assert.equal(check(["Veritas"]), undefined);
  t.procedure = { allowed: ["write"] };
  assert.match(check(["Veritas"]), /step helper/);
});
for (const phone of [false, true])
  test(
    "Private checklist, sharing and manual procedure on " +
      (phone ? "phone" : "desktop"),
    async (t) => {
      const server = await start(
        phone ? {} : { VERITAS_MODEL_URL: "http://127.0.0.1:1" },
      );
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: phone ? 320 : 1440, height: 900 },
        colorScheme: phone ? "dark" : "light",
      });
      page.setDefaultTimeout(4500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (/\/api\/agent(\/launch)?$/.test(r.url())) errors.push(r.url());
      });
      t.after(() => assert.deepEqual(errors, []));
      if (phone) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      const open = () => page.evaluate(() => action("browseTemplates"));
      const pick = page.locator("[data-templates]");
      const steps = page.locator(".screen [name=text]");
      const press = (sel) => page.locator(sel).first().press("Enter");
      await open();
      await pick.selectOption({ label: "Fix a bug" });
      await page.fill(".screen [name=title]", "Patch triage");
      const rows = page.locator(".step-value");
      while ((await rows.count()) > 1)
        await page.locator(".step-remove").last().click();
      await rows.first().fill("Check the fix");
      await rows.first().press("Enter");
      await rows.last().fill("Reproduce the issue");
      await rows.last().press("Enter");
      await rows.last().fill("Review");
      await rows.first().press("Alt+ArrowDown");
      await press("[data-adapt] summary");
      assert.equal(
        await steps.inputValue(),
        "Reproduce the issue\nCheck the fix\nReview",
      );
      await press("[data-private]");
      await synced(page);
      await page.waitForSelector("[data-share]:visible");
      assert.equal(await page.evaluate(() => db.templates.length), 4);
      await page.reload();
      await page.waitForSelector("header");
      await open();
      await pick.selectOption("copy:0");
      await press("[data-adapt] summary");
      await page.waitForSelector("[data-share]:visible");
      await page.locator("[data-share]").scrollIntoViewIfNeeded();
      if (process.env.PICKER_DIR) {
        await mkdir(process.env.PICKER_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.PICKER_DIR +
            "/" +
            (phone ? "phone" : "desktop") +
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
      await press("[data-share]");
      await synced(page);
      assert.equal(
        await page.evaluate(() => db.templates[4][0]),
        "Patch triage",
      );
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await pick.selectOption("4");
      assert.equal(
        await page.inputValue(".screen [name=title]"),
        "Patch triage",
      );
      assert.equal(
        await steps.inputValue(),
        "Reproduce the issue\nCheck the fix\nReview",
      );
      await page.selectOption(".screen [name=reviewBy]", "0");
      const automation = page.locator(".screen [name=format], .screen [name=trigger], .screen [name=escalation], .workflow");
      assert.equal(await automation.count(), 0);
      await press(".screen .primary");
      await synced(page);
      const copied = await page.evaluate(() => db.tasks[0]);
      assert.equal(copied.reviewer, 0);
      assert.equal(copied.checks.length, 3);
      assert.equal(copied.procedure, undefined);
      assert.equal(copied.executor, undefined);
      assert.equal(await automation.count(), 0);
      await open();
      await pick.selectOption("sop:0");
      const original = await steps.inputValue();
      await page.click(".add-step");
      await rows.last().fill("Task only");
      await press(".screen .primary");
      await synced(page);
      await press('[data-a="editCheck:0"]');
      await press("#actions summary");
      const helper = page.locator("[name=stepHelper]");
      if (phone) assert.equal(await helper.count(), 0);
      else {
        assert.equal(await helper.inputValue(), "");
        await helper.selectOption({ label: "Veritas" });
        await page.getByText("Save assigns this step only. No message will be sent and no tools will run.").waitFor();
        assert.equal(await page.evaluate(() => db.tasks[0].checks[0][2]), undefined);
      }
      await press("#actions .primary");
      await synced(page);
      await open();
      await pick.selectOption("sop:0");
      assert.equal(await steps.inputValue(), original);
      await press(".screen .primary");
      await synced(page);
      await page.reload();
      await page.waitForSelector("header");
      const [second, first] = await page.evaluate(() => db.tasks);
      assert.deepEqual(second.procedure, first.procedure);
      assert.equal(first.checks.length, second.checks.length + 1);
      assert.equal(first.checks[0][2], phone ? undefined : "Veritas");
      assert.equal(second.checks[0][2], undefined);
      assert.ok(first.checks.slice(1).every(c => !c[2]));
      assert.equal(first.executor, undefined);
      assert.deepEqual(first.procedure.steps, second.procedure.steps);
      assert.equal(await page.evaluate(() => sopVersion(db.tasks[1].procedure)), 1);
      await page.evaluate(() => action("new"));
      await page.fill(".screen [name=title]", "Confirm launch date");
      assert.equal(await automation.count(), 0);
      await press(".screen .primary");
      await synced(page);
      const plain = await page.evaluate(() => db.tasks[0]);
      assert.equal(plain.title, "Confirm launch date");
      assert.deepEqual(plain.checks, []);
      assert.equal(plain.reviewer, -1);
      assert.equal(plain.procedure, undefined);
      assert.equal(plain.executor, undefined);
    },
  );
