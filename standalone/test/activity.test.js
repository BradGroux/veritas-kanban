import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { joinAsEli, legacyRoomReads, start, synced, watchPage, openBoard } from "./support.js";
import { storage, restoreWorkspace } from "../store.js";

async function fixture(t, personal = false) {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({
    viewport: personal
      ? { width: 320, height: 812 }
      : { width: 1280, height: 860 },
    colorScheme: personal ? "dark" : "light",
  });
  page.setDefaultTimeout(8000);
  watchPage(t, page);
  await openBoard(page, host.url, personal);
  await page.evaluate(() => {
    for (let id = 1; id <= 54; id++)
      db.tasks.push({
        id,
        title: "Review draft " + id,
        desc: "Never display this",
        owner: -1,
        reviewer: -1,
        p: 0,
        type: 0,
        minutes: 0,
        bin: "",
        s: 0,
        checks: [],
        date: "",
        events: [],
        output: "",
      });
    commit();
  });
  await synced(page);
  return { host, page, browser };
}
async function open(page) {
  await page.evaluate(() => go("inbox", 2));
  await page.waitForSelector("vk-activity a");
}
const seq = (page) =>
  page
    .locator("vk-activity a")
    .evaluateAll((rows) => rows.map((x) => Number(x.dataset.seq)));
const range = (start, n) => Array.from({ length: n }, (_, i) => start - i);

function seedOrigins(host, agent, system, sameClock = false) {
  const native = Boolean(process.env.VERITAS_TEST_NATIVE);
  const sql = new DatabaseSync(join(host.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
  try {
    sql.exec("PRAGMA busy_timeout=4000; BEGIN IMMEDIATE");
    const table = native ? "preview_journal" : "journal";
    // Restore the native journal's immutability before committing fixture rows.
    const trigger = native && sql.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='journal_update'").get().sql;
    if (trigger) sql.exec("DROP TRIGGER journal_update");
    const origin = sql.prepare(`UPDATE ${table} SET origin=? WHERE seq=?`);
    assert.equal(origin.run("agent", agent).changes, 1);
    assert.equal(origin.run("system", system).changes, 1);
    if (sameClock) assert.equal(sql.prepare(`UPDATE ${table} SET at=(SELECT at FROM ${table} WHERE seq=?) WHERE seq=?`).run(agent, system).changes, 1);
    if (trigger) sql.exec(trigger);
    sql.exec("COMMIT");
  } finally {
    sql.close();
  }
}
for (const personal of [false, true])
  test(
    "Activity order, actor, keyboard, paging and return on " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const { page } = await fixture(t, personal);
      if (personal) await page.context().setOffline(true);
      await open(page);
      const entries = await page.evaluate(() => api("activity", {}));
      assert.equal(new Set(entries.rows.map((r) => r.at)).size, 1);
      assert.doesNotMatch(
        JSON.stringify(entries),
        /Never display|Review draft/,
      );
      assert.deepEqual(await seq(page), range(54, 25));
      const actor = page.locator("vk-activity select");
      await actor.selectOption({ index: 1 });
      const chosen = await actor.inputValue();
      await page.press("vk-activity [data-older]", "Enter");
      await page.waitForSelector('[data-seq="29"]');
      assert.deepEqual(await seq(page), range(29, 25));
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      if (process.env.ACTIVITY_DIR) {
        await mkdir(process.env.ACTIVITY_DIR, { recursive: true });
        await page.screenshot({
          path: join(
            process.env.ACTIVITY_DIR,
            personal ? "phone.png" : "desktop.png",
          ),
        });
      }
      await page.press('[data-seq="28"]', "Enter");
      await page.waitForSelector("article h1");
      assert.equal(await page.innerText("article h1"), "Review draft 28");
      await page.goBack();
      await page.waitForSelector('[data-seq="28"]');
      assert.equal(await actor.inputValue(), chosen);
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.seq),
        "28",
      );
      await page.click('[data-seq="26"]');
      await page.click('[data-a="back"]');
      await page.waitForSelector('[data-seq="26"]');
      assert.equal(await actor.inputValue(), chosen);
      await page.click("vk-activity [data-older]");
      await page.waitForSelector('[data-seq="1"]');
      assert.deepEqual(await seq(page), range(4, 4));
      await page.click("vk-activity [data-newer]");
      await page.waitForSelector('[data-seq="29"]');
      assert.deepEqual(await seq(page), range(29, 25));
      await actor.selectOption("system");
      await page.waitForSelector('vk-activity p:text("No matching")');
      await page.click("vk-activity [data-reset]");
      await page.waitForSelector('[data-seq="54"]');
      assert.equal(await actor.inputValue(), "");
    },
  );
test("Activity reconnect replaces rows and revocation clears previous links", async (t) => {
  const { host, page: owner, browser } = await fixture(t);
  const user = await browser.newPage();
  user.setDefaultTimeout(10000);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Eli" })).code,
  );
  await joinAsEli(user, host.url, code);
  const id = await user.evaluate(() => db.accounts[me].id);
  await user.evaluate(() => {
    db.tasks[1].title = "Eli edit";
    commit();
  });
  await synced(user);
  await open(user);
  await user.selectOption("vk-activity select", id);
  await user.waitForFunction(
    () => document.querySelectorAll("vk-activity a").length === 1,
  );
  assert.deepEqual(await seq(user), [55]);
  await user.context().setOffline(true);
  await user.click("vk-activity [data-reset]");
  await user.waitForSelector("vk-activity [data-retry]");
  await owner.reload();
  await owner.waitForSelector("header");
  await owner.evaluate(() => {
    archiveTask(db.tasks[1]);
    db.tasks[0].title = "Updated";
    commit();
  });
  await synced(owner);
  await user.context().setOffline(false);
  await user.waitForSelector('vk-activity a:text("Updated")');
  const rows = await seq(user);
  assert.equal(rows.length, 25);
  assert.equal(new Set(rows).size, 25);
  assert.equal(await user.locator('vk-activity [data-task="2"]').count(), 0);
  await owner.evaluate((id) => api("remove", { id }), id);
  await user.waitForSelector(".gate [name=password]");
  assert.equal(await user.locator("vk-activity").count(), 0);
  assert.equal(
    (
      await user.request.post(host.url + "/api/activity", {
        headers: { origin: host.url, "X-Veritas-User": id },
        data: {},
      })
    ).status(),
    401,
  );
});
test("Version five migration retains account attribution and restores the previous journal", async (t) => {
  const { host } = await fixture(t);
  await host.stop();
  const sql = new DatabaseSync(join(host.dir, "veritas.sqlite"));
  legacyRoomReads(sql);
  sql.exec(
    "DROP INDEX journal_time; ALTER TABLE journal DROP COLUMN origin; PRAGMA user_version=5",
  );
  sql.close();
  const upgraded = storage(host.dir);
  const rows = upgraded.activity({}).rows;
  assert.equal(rows[0].origin, "account");
  upgraded.close();
  const file = (await readdir(host.dir)).find((f) =>
    f.startsWith("before-v6-"),
  );
  const dest = join(host.dir, "restored");
  restoreWorkspace(join(host.dir, file), dest);
  const restored = storage(dest);
  assert.deepEqual(restored.activity({}).rows, rows);
  restored.close();
});
test("Origin filters use trusted journal metadata rather than display names or task input", async (t) => {
  const { page, host } = await fixture(t);
  // Read-only agents cannot write tasks. Seed only the isolated test journal.
  seedOrigins(host, 5, 8);
  await page.evaluate(() => {
    db.tasks[0].origin = "agent";
    db.tasks[0].title = "System";
    commit();
  });
  await synced(page);
  await open(page);
  const actor = page.locator("vk-activity select");
  for (const [key, number, label] of [
    ["agent", 5, "Agent"],
    ["system", 8, "System"],
  ]) {
    await actor.selectOption(key);
    await page.waitForSelector('vk-activity small:text-is("' + label + '")');
    assert.deepEqual(await seq(page), [number]);
    const item = page.locator("vk-activity li.entry");
    const [row] = await page.evaluate(async actor =>
      (await api("activity", { actor })).rows, key);
    assert.equal(await item.locator("b").innerText(), "Sam Lee · @samlee");
    assert.equal(await item.locator("time").getAttribute("datetime"), new Date(row.at).toISOString());
    assert.match(await item.locator("p").innerText(), /Created task/);
    assert.equal(await item.locator("a").getAttribute("href"), "#task/" + row.task);
  }
  await actor.selectOption({ index: 1 });
  await page.waitForSelector('[data-seq="55"]');
  const latest = page.locator('vk-activity li.entry:has([data-seq="55"])');
  assert.equal(await latest.locator("small").count(), 0);
  assert.match(await latest.locator("p").innerText(), /Changed/);
  assert.equal(
    (await page.evaluate(() => api("activity", {}))).rows[0].origin,
    "human",
  );
});

test("Squad Chat keyboard search, ordered journal, channels and task access", async (t) => {
  const personal = await fixture(t, true);
  await personal.page.context().setOffline(true);
  await personal.page.keyboard.press("Control+k");
  await personal.page.fill("[name=query]", "Squad Chat");
  await personal.page.locator('#hits [data-a="go:squad"]').press("Enter");
  const panel = personal.page.getByRole("region", { name: "Squad Chat" });
  await panel.getByText("No recent events here.").waitFor();
  assert.ok(await panel.getByText("External delivery disabled").isVisible());
  assert.doesNotMatch(await panel.innerText(), /private agent runs/i);
  assert.equal(await panel.locator("textarea").count(), 0);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));

  const { page, host } = await fixture(t);
  seedOrigins(host, 8, 5, true);
  await page.keyboard.press("Control+k");
  await page.fill("[name=query]", "Squad Chat");
  await page.locator('#hits [data-a="go:squad"]').press("Enter");
  const pane = page.locator("vk-squad");
  await pane.locator("article").first().waitFor();
  assert.deepEqual(await pane.locator("article b").allTextContents(), [
    "Agent",
    "System",
  ]);
  assert.equal(await pane.locator("time[datetime]").count(), 2);
  assert.equal(await pane.locator("[data-task]").count(), 2);
  if (process.env.SQUAD_DIR) {
    await mkdir(process.env.SQUAD_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.SQUAD_DIR, "desktop.png") });
    await page.evaluate(() => action("theme"));
    await page.setViewportSize({ width: 320, height: 812 });
    await page.screenshot({ path: join(process.env.SQUAD_DIR, "phone.png") });
  }
  const outgoing = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/room" && request.postDataJSON()?.action !== "send") return;
    if (path.startsWith("/api/") && !["/api/activity", "/api/squad", "/api/state"].includes(path))
      outgoing.push(path);
  });
  const rows = () => pane.locator("article").evaluateAll(items => items.map(item => [
    item.querySelector("b").textContent,
    item.querySelector("time").dateTime,
    item.querySelector("[data-task]").dataset.task,
  ]));
  const expected = await page.evaluate(async () =>
    Promise.all(["agent", "system"].map(async actor => {
      const [row] = (await api("activity", { actor })).rows;
      return [actor === "agent" ? "Agent" : "System", new Date(row.at).toISOString(), String(row.task)];
    })),
  );
  assert.deepEqual(await rows(), expected);
  assert.equal(expected[0][1], expected[1][1]);
  assert.match(expected[0][1], /^\d{4}-/);
  assert.equal(new Set(expected.map(x => x[2])).size, 2);
  await page.click("[data-a=room]");
  await page.locator("[data-form=room]").waitFor();
  await page.click("[data-a=squad]");
  await pane.locator("article").first().waitFor();
  assert.deepEqual(await rows(), expected);
  await page.context().setOffline(true);
  await pane.evaluate(node => node.refresh());
  const retry = pane.getByRole("button", { name: "Retry" });
  await retry.waitFor();
  assert.deepEqual(await rows(), []);
  await page.context().setOffline(false);
  await pane.locator("article").first().waitFor();
  assert.deepEqual(await rows(), expected);
  await page.route("**/api/squad", route => route.fulfill({
    status: 503, json: { error: "Fixture interruption" },
  }), { times: 1 });
  await pane.evaluate(node => node.refresh());
  await retry.click();
  await pane.locator("article").first().waitFor();
  assert.deepEqual(await rows(), expected);
  assert.deepEqual(outgoing, []);
  await pane.locator("select").selectOption("system");
  assert.deepEqual(await pane.locator("article b").allTextContents(), [
    "System",
  ]);
  await pane.locator("[data-task]").press("Enter");
  await page.waitForSelector(".chat-mini");
  assert.equal(await page.evaluate(() => page), "task");
  await page.click("[data-a=chatResume]");
  await pane.locator("article").first().waitFor();
});
