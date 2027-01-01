import { browserFor } from "./browser-fixture.js";
import { webkit } from "playwright";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { credentials, start, signup, synced } from "./support.js";

async function setup(t, width = 1440, engine) {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t, engine);
  const context = await browser.newContext({
    viewport: { width, height: 860 },
    hasTouch: width < 500,
    reducedMotion: "reduce",
  });
  const errors = [];
  context.on("weberror", (e) => errors.push(e.error().message));
  t.after(() => assert.deepEqual(errors, []));
  const page = await context.newPage();
  await signup(page, server.url);
  await page.evaluate(() => {
    const today = new Date();
    db.tasks = [133, 138, 145].map((id, i) => ({
      id,
      title: ["Publish announcement", "Test reconnect", "Confirm schedule"][i],
      p: 0,
      type: 0,
      owner: i === 2 ? -1 : 0,
      reviewer: -1,
      s: i,
      minutes: 0,
      bin: "",
      events: [],
      block: i === 0 ? "Waiting for approval" : "",
      date:
        i === 1
          ? [
              today.getFullYear(),
              String(today.getMonth() + 1).padStart(2, "0"),
              String(today.getDate()).padStart(2, "0"),
            ].join("-")
          : "2020-01-15",
      checks:
        i === 0
          ? [
              ["Confirm launch", false],
              ["Publish", false],
            ]
          : i === 1
            ? [
                ["Disconnect", true],
                ["Check access after reconnect", false],
              ]
            : [],
    }));
    commit();
  });
  await synced(page);
  return { page, server, context, browser };
}
async function shot(page, name) {
  if (!process.env.BOARD_DIR) return;
  await mkdir(process.env.BOARD_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.BOARD_DIR, name + ".png") });
}
const card = (page, id) => page.locator('.card[data-a="open:' + id + '"]');
async function density(page) {
  await page.click("[data-a=options]");
  await page.click("[data-a=density]");
  await synced(page);
}
test("Cards and Compact retain counts, dates, owner filter and live next steps", async (t) => {
  const { page, context, server } = await setup(t);
  const first = card(page, 133),
    second = card(page, 138);
  assert.match(await first.innerText(), /Waiting for approval/);
  assert.equal(
    await second.locator(".next-step").innerText(),
    "Check access after reconnect",
  );
  assert.equal(await second.locator("time").innerText(), "Today");
  await shot(page, "cards");
  await page.selectOption("[name=filter]", "1");
  await synced(page);
  const counts = () => page.locator(".column .count").allTextContents();
  assert.deepEqual(await counts(), ["1", "1", "0", "0"]);
  const height = (await first.boundingBox()).height;
  await density(page);
  assert.ok((await first.boundingBox()).height < height);
  assert.deepEqual(await counts(), ["1", "1", "0", "0"]);
  await page.reload();
  await page.waitForSelector(".compact .card");
  assert.equal(await page.inputValue("[name=filter]"), "1");
  await shot(page, "compact");
  const other = await context.newPage();
  await other.goto(server.url);
  await card(other, 133).click();
  await first.focus();
  await other.click("[data-a=unblock]");
  await synced(other);
  await first.getByText("Confirm launch").waitFor({ timeout: 9000 });
  assert.ok(await first.evaluate((el) => document.activeElement === el));
  assert.match(await first.locator("time").innerText(), /Overdue/);
  await other.locator("[data-change='check:0']").click();
  await synced(other);
  await first.getByText("Publish", { exact: true }).waitFor({ timeout: 9000 });
  await other.locator("[data-change='check:1']").click();
  await synced(other);
  await first.getByText("Ready for review").waitFor({ timeout: 9000 });
  await density(page);
  assert.deepEqual(await counts(), ["1", "1", "0", "0"]);
  await first.getByText("Ready for review").waitFor();
});
test("Keyboard and drag moves preserve history on rejection, including server refusal", async (t) => {
  const { page } = await setup(t);
  const first = card(page, 133);
  await first.press("Alt+ArrowRight");
  await synced(page);
  assert.equal(
    await first.evaluate((x) => x.closest(".column").dataset.stage),
    "1",
  );
  const before = await page.evaluate(() => structuredClone(db.tasks[0]));
  await page.route(
    "**/api/save",
    (r) =>
      r.fulfill({ status: 403, json: { error: "Cannot move this task." } }),
    { times: 1 },
  );
  await first.press("Alt+ArrowRight");
  await synced(page);
  assert.deepEqual(await page.evaluate(() => db.tasks[0]), before);
  assert.match(await page.innerText("#toast"), /Move rejected/);
  assert.ok(await first.evaluate((el) => document.activeElement === el));
  await first.dragTo(page.locator('[data-stage="3"] .colhead'));
  await synced(page);
  assert.deepEqual(await page.evaluate(() => db.tasks[0]), before);
  await first.dragTo(page.locator('[data-stage="0"] .colhead'));
  await synced(page);
  assert.equal(
    await first.evaluate((x) => x.closest(".column").dataset.stage),
    "0",
  );
});
test("A late move rejection preserves the active rename against the restored task", async (t) => {
  const { page } = await setup(t);
  const first = card(page, 133);
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/api/save", (route) => resolve(route), { times: 1 });
  await first.press("Alt+ArrowRight");
  const route = await promise;
  await first.press("F2");
  const input = page.locator(".rename-task input");
  await input.fill("New announcement");
  await input.press("ArrowLeft");
  await route.fulfill({ status: 403, json: { error: "Move refused" } });
  await synced(page);
  assert.equal(await input.count(), 1);
  assert.equal(await input.inputValue(), "New announcement");
  assert.ok(
    await input.evaluate(
      (el) => el === document.activeElement && el.selectionStart === 15,
    ),
  );
  await input.press("Enter");
  await synced(page);
  await page.reload();
  await first.getByText("New announcement").waitFor({ timeout: 4000 });
  assert.equal(
    await first.evaluate((el) => el.closest(".column").dataset.stage),
    "0",
  );
});
test("Touch stage controls, empty and filtered-empty states, refresh retry and drafts", async (t) => {
  const { page } = await setup(t, 320);
  await page.tap('[data-a="column:1"]');
  await synced(page);
  assert.equal(await page.locator(".column:visible").count(), 1);
  await shot(page, "stage-phone");
  await card(page, 138).tap();
  await page.tap("[data-a=props]");
  await page.selectOption("[data-change=s]", "0");
  await synced(page);
  await page.tap(".back");
  await page.tap('[data-a="column:0"]');
  await synced(page);
  assert.equal(await page.locator(".card:visible").count(), 2);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Keep this draft");
  await synced(page);
  await page.route("**/api/state", (r) => r.abort());
  await page.evaluate(() => syncWorkspace());
  await page.waitForSelector(".refresh-notice");
  assert.equal(
    await page.inputValue(".screen [name=title]"),
    "Keep this draft",
  );
  // Keep the network down through the click so polling cannot win the race.
  await Promise.all([
    page.waitForEvent("requestfailed", (r) => r.url().endsWith("/api/state")),
    page.click(".refresh-notice button"),
  ]);
  await page.waitForSelector(".refresh-notice button:enabled");
  await page.unroute("**/api/state");
  await page.evaluate(() => syncWorkspace());
  await page.waitForSelector(".refresh-notice", { state: "detached" });
  assert.equal(
    await page.inputValue(".screen [name=title]"),
    "Keep this draft",
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    db.tasks.forEach((t) => (t.owner = -1));
    filter = 1;
    render();
  });
  await page.click("[data-a=clearOwner]");
  await synced(page);
  assert.equal(await page.locator(".card").count(), 3);
  await page.evaluate(() => {
    db.tasks.forEach((t) => (t.bin = "backlog"));
    render();
  });
  assert.match(await page.innerText("main"), /No tasks on this board/);
});

const taskRow = (page, id) =>
  page.locator('.task-row[data-a="open:' + id + '"]');
test("List sort order, stable ties, neighbors, filters and bulk selection", async (t) => {
  const { page } = await setup(t);
  const click = (a) => page.click('[data-a="' + a + '"]');
  await click("tab:1");
  const ids = () => page.locator(".task-number").allTextContents();
  const expectOrder = async (values) =>
    assert.deepEqual(
      await ids(),
      values.map((v) => "VK-" + v),
    );
  const sort = async (i) => {
    await click("sortTasks:" + i);
    await synced(page);
  };
  for (const [i, ascending, descending] of [
    [0, [133, 138, 145], [145, 138, 133]],
    [1, [145, 133, 138], [138, 133, 145]],
    [2, [133, 138, 145], [145, 138, 133]],
    [3, [133, 138, 145], [145, 133, 138]],
    [4, [145, 133, 138], [138, 133, 145]],
  ]) {
    await sort(i);
    await expectOrder(ascending);
    assert.match(
      await page.getAttribute(".task-sort [aria-pressed=true]", "aria-label"),
      /ascending/,
    );
    await sort(i);
    await expectOrder(descending);
    assert.match(
      await page.getAttribute(".task-sort [aria-pressed=true]", "aria-label"),
      /descending/,
    );
  }
  assert.ok(
    (await taskRow(page, 133).locator("time").boundingBox()).height < 30,
  );
  await shot(page, "list-sorted");
  await page.selectOption("[name=filter]", "1");
  await expectOrder([138, 133]);
  await taskRow(page, 138).click();
  await click("adjacent:1");
  assert.equal(await page.innerText(".detail h1"), "Publish announcement");
  assert.ok(await page.isDisabled('[data-a="adjacent:1"]'));
  await click("adjacent:0");
  assert.equal(await page.innerText(".detail h1"), "Test reconnect");
  await page.click(".back");
  await expectOrder([138, 133]);
  await click("options");
  await click("bulk");
  await page.click('[data-change="pick:133"]');
  await click("tab:0");
  await density(page);
  await click("tab:1");
  for (const key of [5, 6, 7]) {
    await sort(key);
    assert.ok(await page.isChecked('[data-change="pick:133"]'));
    assert.equal(await page.inputValue("[name=filter]"), "1");
  }
  await sort(0);
  assert.ok(await page.isChecked('[data-change="pick:133"]'));
  assert.equal(await page.inputValue("[name=filter]"), "1");
  await click("bulk");
  await page.reload();
  await taskRow(page, 133).waitFor();
  await expectOrder([133, 138]);
});

test("List updates the same next line on resolve, checklist reorder, completion and reopening", async (t) => {
  const { page, context, server } = await setup(t, 320);
  await page.tap('[data-a="tab:1"]');
  await synced(page);
  const first = taskRow(page, 133);
  const expectNext = async (text) =>
    first
      .locator(".next-step")
      .filter({ hasText: text })
      .waitFor({ timeout: 9000 });
  assert.equal(await taskRow(page, 138).locator("time").innerText(), "Today");
  assert.match(await taskRow(page, 145).innerText(), /Unassigned/);
  assert.equal(
    await taskRow(page, 145).locator(".next-step").innerText(),
    "Content",
  );
  await expectNext("Waiting for approval");
  await shot(page, "list-phone");
  const other = await context.newPage();
  await other.goto(server.url);
  await taskRow(other, 133).click();
  await first.focus();
  await other.tap("[data-a=unblock]");
  await synced(other);
  await other.tap("[data-a=props]");
  await other.selectOption("[data-change=s]", "1");
  await synced(other);
  await first.getByText("In progress").waitFor({ timeout: 9000 });
  await expectNext("Confirm launch");
  assert.ok(await first.evaluate((el) => document.activeElement === el));
  const firstRow = await first.innerText();
  assert.match(firstRow, /Sam Lee/);
  assert.match(firstRow, /Overdue/);
  assert.equal(await page.locator(".task-row").count(), 3);
  await other.evaluate(() => {
    task().checks.reverse();
    task().title = "Long".repeat(60);
    commit();
  });
  await synced(other);
  await expectNext("Publish");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await other.evaluate(() => {
    task().checks.forEach((c) => (c[1] = true));
    commit();
  });
  await synced(other);
  await expectNext("Ready for review");
  await other.evaluate(() => action("complete"));
  await synced(other);
  await expectNext("Completed");
  assert.doesNotMatch(await first.innerText(), /Overdue/);
  await other.evaluate(() => action("reopen"));
  await synced(other);
  await expectNext("Ready for review");
  assert.match(await first.innerText(), /Overdue/);
  await page.evaluate(() => {
    db.tasks.forEach((t) => (t.owner = -1));
    filter = 1;
    render();
  });
  await page.tap("[data-a=clearOwner]");
  await synced(page);
  assert.equal(await page.locator(".task-row").count(), 3);
});

for (const width of [320, 1440])
  test("Project shortcuts act only on focused work at " + width, async (t) => {
    const { page } = await setup(t, width);
    await page.evaluate((dark) => {
      db.dark = dark;
      db.projects.push("Next");
      commit();
    }, width === 320);
    await synced(page);
    const first = card(page, 133);
    await first.press("d");
    assert.match(await page.innerText("#toast"), /blocker/);
    await first.press("F2");
    const input = page.locator(".rename-task input");
    await input.fill("Ignore");
    await input.press("Alt+2");
    await input.press("d");
    await input.press("Escape");
    assert.equal(await page.evaluate(() => p), 0);
    assert.ok(await first.evaluate((el) => el === document.activeElement));
    assert.match(await first.innerText(), /Publish announcement/);
    await first.dispatchEvent("keydown", {
      key: "F2",
      isComposing: true,
      bubbles: true,
    });
    assert.equal(await input.count(), 0);
    await first.press("F2");
    await input.fill("Prepare launch");
    await input.press("Alt+p");
    assert.equal(await page.locator(".project-picker").count(), 0);
    await shot(page, "rename-" + width);
    await input.press("Enter");
    await synced(page);
    assert.match(await first.innerText(), /Prepare launch/);
    assert.ok(await first.evaluate((el) => el === document.activeElement));
    await first.press("]");
    await synced(page);
    assert.match(await page.innerText("#toast"), /In progress/);
    await first.press("[");
    await synced(page);
    assert.equal(await page.evaluate(() => db.tasks[0].s), 0);
    await page.evaluate(() => {
      db.tasks[1].checks[1][1] = true;
      commit();
    });
    await synced(page);
    await card(page, 138).press("d");
    await synced(page);
    assert.equal(await page.evaluate(() => db.tasks[1].s), 3);
    assert.match(await page.locator("#toast[role=status]").innerText(), /Done/);
    await first.press("Alt+2");
    await page.waitForFunction(() => p === 1);
    await page.keyboard.press("Alt+1");
    await first.waitFor();
    await page.click('[data-a="tab:1"]');
    const row = page.locator('.task-row[data-a="open:138"]');
    await row.press("F2");
    await input.fill("Reconnect");
    await input.press("Enter");
    await synced(page);
    assert.match(await row.innerText(), /Reconnect/);
    await page.evaluate(() => {
      db.accounts[me].role = "viewer";
      render();
    });
    await row.press("F2");
    assert.equal(await input.count(), 0);
    await row.press("]");
    assert.match(await page.innerText("#toast"), /cannot edit/);
  });

for (const engine of process.env.TEST_WEBKIT ? [null, webkit] : [null])
  test(
    "Phone recovery and stable List rows on " + (engine ? "WebKit" : "Chrome"),
    async (t) => {
      const { page, context, server, browser } = await setup(t, 320, engine);
      page.setDefaultTimeout(8500);
      if (engine) await page.evaluate(() => action("theme"));
      await page.tap('[data-a="column:1"]');
      await card(page, 138).tap();
      await page.tap(".back");
      await page.tap('[data-a="column:0"]');
      await synced(page);
      await page.tap('[data-a="tab:1"]');
      await page.tap('[data-a="sortTasks:1"]');
      await synced(page);
      await page.reload();
      await page.waitForSelector('[data-a="sortTasks:1"][aria-pressed=true]');
      const row = taskRow(page, 133);
      const widths = [290, 320, 330, 360, 390, 640, 768];
      const measure = async (blocked) => {
        const snapshots = [];
        for (const width of widths) {
          await page.setViewportSize({ width, height: 840 });
          const data = await row.evaluate((el) => {
            const cells = [".task-owner", ".task-progress", "time"].map((q) =>
              el.querySelector(q),
            );
            return {
              height: el.offsetHeight,
              cells: cells.map((c) => [
                c.innerText,
                c.offsetLeft,
                c.offsetTop - el.offsetTop,
                c.offsetWidth,
                c.offsetHeight,
              ]),
              overflow: document.documentElement.scrollWidth - innerWidth,
            };
          });
          if (process.env.MOBILE_DIR) {
            await mkdir(process.env.MOBILE_DIR, { recursive: true });
            await row.screenshot({
              path: join(
                process.env.MOBILE_DIR,
                (engine ? "webkit" : "chrome") +
                  "-" +
                  width +
                  "-" +
                  blocked +
                  ".png",
              ),
            });
          }
          assert.ok(data.overflow <= 0, JSON.stringify({ width, data }));
          snapshots.push(data);
        }
        return snapshots;
      };
      const before = await measure(true);
      const other = await context.newPage();
      await other.goto(server.url);
      await taskRow(other, 133).tap();
      // WebKit reports route.abort as a cross-origin page error. Simulate
      // a service outage there and a dropped connection in Chromium.
      // Keep background refresh offline until Retry has actually been
      // activated. Otherwise a poll can remove the button mid-tap.
      let offline = true;
      await page.exposeFunction("resumeConnection", () => {
        offline = false;
      });
      await page.route("**/api/state", (r) => {
        if (!offline) return r.continue();
        return engine
          ? r.fulfill({
              status: 503,
              json: { error: "Temporarily unavailable" },
            })
          : r.abort();
      });
      await other.tap("[data-a=unblock]");
      await synced(other);
      await other.close();
      await page.bringToFront();
      await page.evaluate(() => syncWorkspace());
      const retry = page.locator(".refresh-notice button");
      await retry.evaluate((button) => {
        button.addEventListener("click", () => window.resumeConnection(), {
          capture: true,
          once: true,
        });
      });
      await retry.tap();
      assert.equal(offline, false);
      await row.getByText("Confirm launch").waitFor();
      await page.unroute("**/api/state");
      const after = await measure(false);
      assert.deepEqual(after, before);
      await page.setViewportSize({ width: 320, height: 750 });
      await page.evaluate(() => { filter = 99; render(); });
      assert.equal(await page.locator(".task-row").count(), 0);
      await page.tap("[data-a=clearOwner]");
      await synced(page);
      await row.waitFor();
      await page.waitForSelector('[data-a="sortTasks:1"][aria-pressed=true]');
      const long =
        "Confirm the full delivery address with the volunteer responsible for setting up the Friday workshop before sharing the invitation.";
      await page.evaluate((long) => {
        db.tasks[0].checks[0][0] = long;
        document.documentElement.style.fontSize = "20px";
        render();
      }, long);
      assert.ok((await row.ariaSnapshot()).includes(long));
      assert.ok(
        await row.evaluate(
          (el) =>
            el.querySelector("time").scrollWidth <= el.clientWidth &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await row.tap();
      await page.getByText(long, { exact: true }).first().waitFor();
      await page.tap(".back");
      await page.waitForSelector('.task-row[data-a="open:133"]:focus');
      for (const [width, height] of [
        [320, 430],
        [640, 280],
      ]) {
        await page.setViewportSize({ width, height });
        await page.tap("header [data-a=menu]");
        await page.waitForSelector("aside.open");
        await page.keyboard.press("Escape");
        await page.tap("header [data-a=new]");
        await page.fill(".screen [name=title]", "Draft in reduced space");
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.keyboard.press("Escape");
      }
      await page.tap("header [data-a=new]");
      await page.fill(".screen [name=title]", "Private draft before expiry");
      await synced(page);
      const native = Boolean(process.env.VERITAS_TEST_NATIVE);
      const sql = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
      try {
        sql.exec("PRAGMA busy_timeout=4000");
        const table = native ? "preview_sessions" : "sessions";
        assert.ok(sql.prepare(`UPDATE ${table} SET idle=0`).run().changes > 0);
      } finally {
        sql.close();
      }
      await page.waitForSelector(".gate [name=username]");
      assert.doesNotMatch(
        await page.innerText("body"),
        /Publish announcement|Private draft/,
      );
      await page.reload();
      await page.waitForSelector(".gate [name=username]");
      await phoneSignIn(browser, server);
      assert.equal(await page.locator(".task-row").count(), 0);
    },
  );

for (const width of [320, 1440])
  test(
    "Authenticated large board, keyboard moves and plain text evidence at " +
      width,
    async (t) => {
      const { page } = await setup(t, width);
      const sample = "<article data-sample>Workshop notes</article>";
      await page.evaluate(
        ({ sample, dark }) => {
          db.dark = dark;
          db.tasks[0].output = sample;
          for (let i = 0; i < 497; i++)
            db.tasks.push({
              ...db.tasks[2],
              id: 200 + i,
              title: "Workshop item " + i,
              s: i % 4,
            });
          commit();
        },
        { sample, dark: width === 320 },
      );
      await synced(page);
      const hold = Promise.withResolvers();
      await page.route("**/api/state", async (route) => {
        await hold.promise;
        await route.continue();
      }, { times: 1 });
      const response = await page.reload({ waitUntil: "commit" });
      try {
        await page.getByRole("status").filter({ hasText: "Loading workspace" }).waitFor();
      } finally {
        hold.resolve();
      }
      assert.match(
        response.headers()["content-security-policy"],
        /script-src 'self'/,
      );
      assert.equal(response.headers()["x-content-type-options"], "nosniff");
      const first = card(page, 133);
      await first.waitFor();
      assert.equal(await page.locator(".board .card").count(), 500);
      if (width === 320) await page.click('[data-a="column:0"]');
      await first.press("]");
      await synced(page);
      if (width === 320) {
        assert.equal(await first.isVisible(), false);
        await page.waitForSelector(".stage-picker [aria-pressed=true]:focus");
        await page.click('[data-a="column:1"]');
      } else await page.waitForSelector('.card[data-a="open:133"]:focus');
      await first.press("Enter");
      await page.click('[data-a="section:Results"]');
      await page.getByText(sample, { exact: true }).waitFor();
      assert.equal(
        await page.locator("[data-sample],iframe,object,embed").count(),
        0,
      );
      await shot(page, "evidence-" + width);
    },
  );

test("Expired save clears the session without offering an export of the pending draft", async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => {
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.matches?.(".sync-warning"))
            sessionStorage.setItem("showedWarning", "yes");
    }).observe(document.body, { childList: true });
  });
  // Let background refreshes see the live session until the draft reaches save.
  let expired = false;
  await page.route("**/api/save", (r) => {
    if (r.request().postDataJSON().data.draft !== "Private pending draft")
      return r.continue();
    expired = true;
    return r.fulfill({ status: 401, json: { error: "Sign in again." } });
  });
  await page.route("**/api/state", (r) =>
    expired ? r.fulfill({ status: 200, json: { login: true } }) : r.continue(),
  );
  await page.click("header [data-a=new]");
  await page.evaluate(() => syncWorkspace());
  await page.fill(".screen [name=title]", "Private pending draft");
  await page.waitForSelector(".gate [name=username]");
  assert.equal(expired, true);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("showedWarning")),
    null,
  );
});

test("Leaving a board cancels pending refresh reads without retrying in the departing page", async (t) => {
  const { page } = await setup(t);
  let reads = 0;
  await page.route("**/api/state", () => {
    reads++;
  });
  const request = page.waitForRequest("**/api/state");
  await page.evaluate(() => {
    window.pendingRead = syncWorkspace();
  });
  await request;
  const cancelled = page.waitForEvent("requestfailed", {
    predicate: (r) => r.url().endsWith("/api/state"),
    timeout: 2500,
  });
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  await cancelled;
  await page.evaluate(async () => {
    await window.pendingRead;
    await syncWorkspace();
  });
  assert.equal(reads, 1);
  assert.equal(await page.locator(".refresh-notice").count(), 0);
});

test("Phone stage filters keep all five choices together above the board", async (t) => {
  const { page } = await setup(t, 390);
  for (const width of [390, 320, 460]) {
    await page.setViewportSize({ width, height: 860 });
    const picker = page.locator(".stage-picker");
    await picker.waitFor();
    const positions = await picker.locator("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const { top, bottom } = button.getBoundingClientRect();
        return {
          top,
          bottom,
          overflow: button.scrollWidth - button.clientWidth,
        };
      }),
    );
    assert.equal(positions.length, 5);
    const board = await page.locator(".board").boundingBox();
    for (const button of positions) {
      assert.equal(button.top, positions[0].top);
      assert.ok(button.overflow <= 1);
      assert.ok(board.y - button.bottom >= 12);
    }
    await shot(page, "filters-" + width);
  }
});

for (const engine of process.env.TEST_WEBKIT ? [null, webkit] : [null])
  for (const width of [320, 1440]) {
    test(
      "List urgency, live unblock, saved order and reset at " +
        width +
        (engine ? " WebKit" : ""),
      async (t) => {
        const { page, context, server } = await setup(t, width, engine);
        page.setDefaultTimeout(7000);
        await page.evaluate(() => {
          db.dark = innerWidth === 320;
          db.tasks[0].date = "2099-01-10";
          const copy = { ...db.tasks[2], s: 0 };
          db.tasks.push(
            { ...copy, id: 140 },
            { ...copy, id: 150, date: "" },
            { ...copy, id: 155, date: "2019-01-01", s: 3 },
          );
          commit();
        });
        await synced(page);
        const snapshot = () => page.evaluate(() => JSON.stringify(db.tasks));
        const original = await snapshot();
        await page.click('[data-a="tab:1"]');
        const order = async (...ids) =>
          assert.deepEqual(
            await page.locator(".task-number").allTextContents(),
            ids.map((id) => "VK-" + id),
          );
        const choose = async (name) => {
          const button = page.getByRole("button", { name, exact: true });
          await button.press("Enter");
          await synced(page);
          assert.equal(await button.getAttribute("aria-pressed"), "true");
          assert.ok(
            await button.evaluate((el) => document.activeElement === el),
          );
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
        };
        await choose("Due soon");
        await order(140, 145, 138, 133, 150, 155);
        await page.reload();
        await page.waitForSelector('[data-a="sortTasks:6"][aria-pressed=true]');
        await order(140, 145, 138, 133, 150, 155);
        await choose("Original order");
        await order(133, 138, 145, 140, 150, 155);
        await choose("Blocked first");
        await order(133, 140, 145, 138, 150, 155);
        const after = JSON.parse(await snapshot());
        assert.deepEqual(after, JSON.parse(original));
        await page.reload();
        await page.waitForSelector('[data-a="sortTasks:5"][aria-pressed=true]');
        await order(133, 140, 145, 138, 150, 155);
        const other = await context.newPage();
        await other.goto(server.url);
        await taskRow(other, 133).click();
        const row = taskRow(page, 133);
        await row.focus();
        await other.click("[data-a=unblock]");
        await synced(other);
        await row.getByText("Confirm launch").waitFor();
        await order(140, 145, 138, 133, 150, 155);
        assert.ok(await row.evaluate((el) => document.activeElement === el));
        await other.click("[data-a=more]");
        await other.click("[data-a=archive]");
        await synced(other);
        await row.waitFor({ state: "detached" });
        await page.waitForSelector(".tabs .chosen:focus");
        assert.equal(await page.innerText(".tabs .chosen"), "List");
        await order(140, 145, 138, 150, 155);
      },
    );
  }

async function phoneSignIn(browser, server) {
  for (const [width, height] of [
    [320, 430],
    [430, 280],
    [640, 280],
  ]) {
    const phone = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    phone.setDefaultTimeout(5500);
    const errors = [];
    phone.on("pageerror", (e) => errors.push(e.message));
    try {
      await phone.goto(server.url);
      await phone.fill("[name=username]", credentials.username);
      await phone.fill("[name=password]", credentials.password);
      await phone.tap(".gate .primary");
      await phone.tap("header [data-a=menu]");
      await phone.tap('aside.open [data-a="pr:0"]');
      await phone.tap('[data-a="tab:0"]');
      if (width < 464) {
        await phone.tap('[data-a="column:0"]');
        await card(phone, 133).waitFor();
        await phone.tap('[data-a="column:1"]');
        await card(phone, 133).waitFor({ state: "hidden" });
      } else {
        await card(phone, 133).waitFor();
      }
      await card(phone, 138).waitFor();
      await phone.tap('[data-a="tab:1"]');
      const item = taskRow(phone, 138);
      assert.ok(
        await item.evaluate(
          (el) =>
            el.querySelector(".task-owner").getBoundingClientRect().top >=
            el.querySelector(".task-name").getBoundingClientRect().bottom,
        ),
      );
      await item.press("F2");
      const input = phone.locator(".rename-task input");
      const title = "Reconnect at " + width;
      await input.fill(title);
      await input.press("Enter");
      await synced(phone);
      await phone.reload();
      await item.getByText(title, { exact: true }).waitFor();
      assert.ok(
        await phone.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.deepEqual(errors, []);
    } finally {
      await phone.close();
    }
  }
}

for (const compact of [false, true])
  test("Live stage, blocker and check changes in " + (compact ? "Compact" : "Cards"), async (t) => {
    const { page, context, server } = await setup(t);
    if (compact) await density(page);
    const observer = card(page, 133);
    const editor = await context.newPage();
    await editor.goto(server.url);
    const writer = card(editor, 133);
    const original = await page.evaluateHandle(() => document);
    const check = async (label, stage) => {
      await observer.getByText(label, { exact: true }).waitFor({ timeout: 9000 });
      await page.waitForSelector('.column[data-stage="' + stage + '"] [data-a="open:133"]');
      assert.equal(await page.evaluate((d) => d === document, original), true);
      assert.equal(await page.locator(".compact").count() > 0, compact);
      const date = observer.locator("time");
      assert.match(await date.innerText(), /Overdue/);
      assert.ok(await date.evaluate((el) => {
        const { left, right, width } = el.getBoundingClientRect();
        const card = el.closest(".card").getBoundingClientRect();
        return width > 0 && left >= card.left && right <= card.right && el.scrollWidth <= el.clientWidth;
      }));
    };
    await writer.press("]");
    await synced(editor);
    await check(compact ? "Blocked · Waiting for approval" : "Waiting for approval", 1);
    await writer.click();
    await editor.click("[data-a=unblock]");
    await synced(editor);
    await check("Confirm launch", 1);
    for (const [i, label] of ["Publish", "Ready for review"].entries()) {
      await editor.click('[data-change="check:' + i + '"]');
      await synced(editor);
      await check(label, 1);
    }
    await editor.click('[data-change="check:0"]');
    await synced(editor);
    await check("Confirm launch", 1);
    await original.dispose();
  });

test("Project shortcuts leave composing input and the project picker alone", async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => { db.projects.push("Second project"); commit(); });
  await synced(page);
  const first = card(page, 133);
  await first.focus();
  for (const key of ["F2", "]", "[", "d", "2"]) {
    await first.dispatchEvent("keydown", { key, code: key === "2" ? "Digit2" : key,
      altKey: key === "2", isComposing: true, bubbles: true });
  }
  assert.equal(await page.locator(".rename-task").count(), 0);
  await first.press("Alt+p");
  const input = page.locator(".project-picker input");
  await input.fill("Second");
  for (const key of ["Alt+2", "F2", "]", "[", "d"]) await input.press(key);
  assert.ok(await input.isVisible());
  await input.press("Escape");
  // Chromium consumes Escape to clear a nonempty search field first.
  if (await input.isVisible() && await input.evaluate((el) => el.closest("dialog").open)) {
    assert.equal(await input.inputValue(), "");
    await input.press("Escape");
  }
  await page.waitForSelector(".project-picker", { state: "hidden" });
  assert.ok(await first.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await page.evaluate(() => [p, db.tasks[0].s, db.tasks[0].title]), [0, 0, "Publish announcement"]);
});

for (const compact of [false, true])
  test("Touch rejection and refresh preserve the selected task and draft in " + (compact ? "Compact" : "Cards"), async t => {
    const {page} = await setup(t, 320);
    if (compact) await density(page);
    await page.tap('[data-a="column:1"]');
    await synced(page);
    const original = await page.evaluate(() => db.tasks);
    await card(page, 138).tap();
    await page.tap("[data-a=props]");
    await page.route("**/api/save", route => route.fulfill({
      status: 403, json: {error: "Move refused"},
    }), {times: 1});
    await page.selectOption("[data-change=s]", "0");
    await synced(page);
    assert.deepEqual(await page.evaluate(() => db.tasks), original);
    assert.equal(await page.evaluate(() => task().id), 138);
    assert.match(await page.innerText("#toast"), /Move rejected/);
    await page.tap(".back");
    assert.equal(await page.locator(".card:visible").count(), 1);
    assert.ok(await card(page, 138).isVisible());
    assert.equal(await page.evaluate(() => compactCards()), compact);
    await page.tap("header [data-a=new]");
    await page.fill(".screen [name=title]", "Confirm the release date");
    await synced(page);
    const pending = Promise.withResolvers();
    const release = Promise.withResolvers();
    let offline = true;
    await page.exposeFunction("restoreOnRetry", () => { offline = false; });
    await page.route("**/api/state", async route => {
      if (!offline) return route.continue();
      pending.resolve();
      await release.promise;
      await route.fulfill({status:503, json:{error:"Unavailable"}});
    });
    const refresh = page.evaluate(() => syncWorkspace());
    await pending.promise;
    const unchanged = async () => {
      assert.deepEqual(await page.evaluate(() => db.tasks), original);
      assert.equal(await page.inputValue(".screen [name=title]"), "Confirm the release date");
    };
    try { await unchanged(); } finally { release.resolve(); }
    await refresh;
    await page.waitForSelector(".refresh-notice");
    assert.match(await page.innerText(".refresh-notice"), /Updates paused/);
    await unchanged();
    await page.locator(".refresh-notice button").evaluate(button => {
      button.addEventListener("click", () => window.restoreOnRetry(), {once:true, capture:true});
    });
    await page.tap(".refresh-notice button");
    assert.equal(offline, false);
    await page.waitForSelector(".refresh-notice", {state:"detached"});
    await unchanged();
  });

for (const dark of [false, true]) {
  test(`Drop below a short column in ${dark ? "dark" : "light"} mode`, async (t) => {
    const { page } = await setup(t);
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action("theme");
      for (const task of db.tasks) task.s = 0;
      commit();
      go("project", 0);
    }, dark);
    await synced(page);
    const target = page.locator('.column[data-stage="1"]');
    const box = await target.boundingBox();
    const last = page.locator('.column[data-stage="0"] .card').last();
    const id = Number((await last.getAttribute("data-a")).split(":")[1]);
    const source = await last.boundingBox();
    const x = source.x + source.width / 2;
    const y = source.y + source.height / 2;
    const tx = box.x + box.width / 2;
    assert.ok(y > box.y + box.height);
    const stage = () => page.evaluate(async (id) =>
      (await api("state")).shared.tasks.find((task) => task.id === id).s, id);
    await page.route("**/api/save", (route) =>
      route.fulfill({ status: 403, json: { error: "Cannot move this task." } }),
      { times: 1 },
    );
    for (const attempt of ["cancel", "denied", "retry"]) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(tx, y, { steps: 12 });
      await page.mouse.move(tx + 1, y);
      assert.ok(await target.evaluate((el) => el.classList.contains("over")));
      if (attempt === "cancel") await page.keyboard.press("Escape");
      await page.mouse.up();
      await synced(page);
      if (attempt === "denied") assert.match(await page.innerText("#toast"), /Move rejected/);
      const expected = attempt === "retry" ? 1 : 0;
      assert.equal(await stage(), expected);
      assert.equal(await card(page, id).evaluate((el) => Number(el.closest(".column").dataset.stage)), expected);
      assert.equal(await page.locator(".board.is-dragging, .column.over").count(), 0);
    }
  });
}
