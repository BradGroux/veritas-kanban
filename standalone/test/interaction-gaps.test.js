import test from "node:test";
import assert from "node:assert/strict";
import { start, launch, signup, synced } from "./support.js";

for (const theme of ["light", "dark"])
  test("Interaction recovery in " + theme, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await launch();
    t.after(() => browser.close());
    const p = await browser.newPage({ colorScheme: theme });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await signup(p, host.url);
    await p.evaluate((dark) => {
      if (isDark(db) !== dark) action("theme");
    }, theme === "dark");
    await synced(p);
    await p.waitForSelector(theme === "dark" ? "body.dark" : "body:not(.dark)");
    await t.test(
      "Recent changes and full activity recover after retry in " + theme,
      async () => {
        const fail = () =>
          p.route(
            "**/api/activity",
            (route) =>
              route.fulfill({ status: 503, json: { error: "Offline" } }),
            { times: 1 },
          );
        await fail();
        await p.evaluate(() => go("mine", 3));
        await p.locator('vk-home-activity button:text("Retry")').press("Enter");
        await p.waitForSelector(
          'vk-home-activity:has-text("No recent changes")',
        );
        await fail();
        await p.click("[data-a=allActivity]");
        await p.waitForSelector("vk-activity [data-retry]");
        assert.match(await p.innerText("vk-activity"), /Activity unavailable/);
        await p.press("vk-activity [data-retry]", "Enter");
        await p.waitForSelector("vk-activity [data-retry]", {
          state: "hidden",
        });
        await p.waitForSelector('vk-activity:has-text("No matching")');
      },
    );
    await t.test("Workflow, reviewer and report boundaries in " + theme, async () => {
      const report = await p.evaluate(async () => {
        const w = await import("/workflow.js"),
          a = await import("/access.js"),
          m = await import("/metrics.js");
        const task = {
          checks: [["Publish", false]],
          s: 1,
          events: [],
          procedure: { steps: ["Publish"] },
          reviewer: -1,
        };
        const board = { accounts: [{ role: "owner" }] };
        const labels = [
          a.reviewerLabel(board, task),
          a.reviewerLabel(board, { ...task, s: 2 }),
          a.reviewerLabel(
            { accounts: [...board.accounts, { role: "member" }] },
            { ...task, s: 2 },
          ),
        ];
        const states = [];
        for (const kind of [
          "step-failed",
          "step-retried",
          "work-cancelled",
          "work-resumed",
        ]) {
          if (!w.transition(task, kind, "Test", 0, 123)) throw Error(kind);
          states.push(w.progress(task).steps[0].status);
          if (w.stop(task)) {
            if (a.policyFor(board, 0, "complete", task).source !== "Workflow")
              throw Error("not blocked");
            if (
              !w
                .workflowError(task, { ...task, s: 2 }, 0)
                ?.includes("steps or status")
            )
              throw Error("status");
            if (
              !w
                .workflowError(task, { ...task, block: "" }, 0)
                ?.includes("clear the blocker")
            )
              throw Error("clear");
          }
        }
        const messages = ["2026-02-30", "2027-01-02", "2025-01-01"].map((x) => {
          try {
            m.period(x, "2027-01-01");
          } catch (e) {
            return e.message;
          }
        });
        return { labels, states, messages };
      });
      assert.deepEqual(report, {
        labels: [
          "None assigned",
          "Workspace owner",
          "Assign an eligible reviewer",
        ],
        states: ["Failed", "Running", "Cancelled", "Running"],
        messages: [
          "Choose valid dates.",
          "Start must be on or before end.",
          "Choose up to 366 days.",
        ],
      });
    });
    await t.test(
      "Conflict summaries use the outgoing relationship and readable labels in " + theme,
      async () => {
        const results = await p.evaluate(() => {
          const b = {
            accounts: [{ id: "m", name: "Sam" }],
            projects: ["Launch"],
            types: ["Bug"],
          };
          const example = {
            priority: 1,
            p: 0,
            type: 0,
            watchers: ["m", "missing"],
            checks: [
              ["Run", true],
              ["Check", false, "Sam"],
            ],
            links: [
              { kind: "dependsOn", target: 5 },
              { kind: "verifies", target: 6 },
              { kind: "related", target: 7 },
            ],
            sources: [{ name: "plan" }],
            requirements: [{ title: "QA", version: 2 }],
            gate: { proof: 1, approval: true },
            events: [[0, "Sent"]],
            goalEvents: [{ note: "Ship" }],
            versions: ["v1"],
            started: 100,
            archivedAt: 200,
            bin: "archive",
          };
          return [
            Object.entries(example).map(([k, v]) => conflictValue(k, v, b)),
            priorityNames[1],
            new Date(100).toLocaleString(),
            new Date(200).toLocaleString(),
          ];
        });
        const [actual, priority, start, end] = results;
        assert.deepEqual(actual, [
          priority,
          "Launch",
          "Bug",
          "Sam, Former member",
          "☑ Run\n☐ Check · Sam",
          "Depends on VK-5\nVerifies VK-6\nRelated to VK-7",
          "plan",
          "QA · Version 2",
          "Evidence stage 1 · Approval required",
          "Sent",
          "Ship",
          "1 earlier version",
          start,
          end,
          "Archive",
        ]);
      },
    );
    await t.test(
      "Inline type cancellation and creation preserve the draft in " + theme,
      async () => {
        await p.evaluate(() => go("project"));
        await p.keyboard.press("n");
        await p.fill(".compose-title", "Draft");
        const kind = p.locator("select[name=kind]").first();
        const original = await kind.inputValue();
        await kind.selectOption("add");
        await p.press(".type-editor input", "Escape");
        assert.equal(await kind.inputValue(), original);
        await kind.selectOption("add");
        await p.fill(".type-editor input", "Launch");
        await p.press(".type-editor input", "Enter");
        await synced(p);
        assert.equal(
          await kind.locator("option:checked").innerText(),
          "Launch",
        );
        assert.equal(await p.inputValue(".compose-title"), "Draft");
      },
    );
    assert.deepEqual(errors, []);
  });
for (const dark of [false, true])
  test(
    "Task family, bulk edit and diagnostics fallbacks dark=" + dark,
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const p = await browser.newPage({ colorScheme: dark ? "dark" : "light" });
      p.setDefaultTimeout(9000);
      await p.goto(host.url + "/?personal");
      await p.waitForSelector("header");
      await p.evaluate((d) => {
        if (isDark(db) !== d) action("theme");
      }, dark);
      await synced(p);
      await p.waitForSelector(dark ? "body.dark" : "body:not(.dark)");
      await p.keyboard.press("n");
      await p.fill(".compose-title", "Release");
      await p.click(".screen .primary");
      await synced(p);
      await p.evaluate(() => openTask(db.tasks[0].id));
      await p.click("[data-a=subtask]");
      const title = p.locator("[data-form=subtask] [name=title]");
      await title.fill("  ");
      await title.press("Enter");
      assert.equal(
        await title.evaluate((el) => el.validationMessage),
        "Enter a subtask title.",
      );
      await title.fill("Documentation");
      await title.press("Enter");
      await synced(p);
      await p.waitForSelector("[data-a=subtask]:focus");
      const [child, parent] = await p.evaluate(() => db.tasks.map((t) => t.id));
      await p.evaluate((id) => openTask(id), child);
      await p.getByRole("button", { name: "Parent · Release" }).click();
      assert.equal(await p.evaluate(() => task().id), parent);
      await p.evaluate(() => {
        go("project", 1);
        action("bulk");
      });
      for (const box of await p.locator('[data-change^="pick:"]').all())
        await box.check();
      await p.click("[data-a=bulkEdit]");
      assert.equal(await p.inputValue(".screen [name=type]"), "");
      await p.fill(".screen [name=due]", "2027-06-05");
      await p.click(".screen .primary");
      await synced(p);
      assert.deepEqual(await p.evaluate(() => db.tasks.map((t) => t.date)), [
        "2027-06-05",
        "2027-06-05",
      ]);
      await p.evaluate(() => action("bulk"));
      await p.locator('[data-change^="pick:"]').first().check();
      await p.click("[data-a=bulkEdit]");
      await p.check(".screen [name=clear]");
      await p.click(".screen .primary");
      await synced(p);
      assert.deepEqual(
        await p.evaluate(() => db.tasks.map((t) => t.date).sort()),
        ["", "2027-06-05"],
      );
      await p.evaluate(() => go("settings"));
      await p.click("[data-a=directory]");
      await p.fill("#settings-search", "unavailable-setting-xyz");
      await p.getByText("No matching settings").waitFor();
      await p.fill("#settings-search", "connection diagnostics");
      await p.click('[data-a="directory:security"]');
      await p.press(".diagnostic-panel summary", "Enter");
      await p.waitForSelector("[data-seq]");
      await p.evaluate(() => {
        navigator.clipboard.writeText = async () => {
          throw Error("No clipboard");
        };
      });
      const pos = p.locator("vk-diagnostics [readonly]");
      for (const selector of [
        "vk-diagnostics [readonly]",
        "vk-diagnostics [data-copy]",
      ]) {
        await p.click(selector);
        await p.waitForFunction(() => {
          const f = document.querySelector("vk-diagnostics [readonly]");
          return (
            f.value.length > 0 &&
            f.selectionStart === 0 &&
            f.selectionEnd === f.value.length
          );
        });
        assert.equal(
          await pos.evaluate((f) => f === document.activeElement),
          true,
        );
      }
      await p.getByText("Position selected. Use Copy to save it.").waitFor();
      assert.equal(await p.isVisible("vk-diagnostics [data-retry]"), false);
    },
  );
