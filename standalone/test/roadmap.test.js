import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { automaticBackups } from "../automatic-backups.js";
import { storage, restoreWorkspace, verifyWorkspaceBackup } from "../store.js";
import { linkError, dependencyError } from "../public/links.js";
import { start, signup, synced } from "./support.js";
test("Dependencies include subtask completion edges", () => {
  const board = {
    tasks: [
      { id: 1, s: 1 },
      { id: 2, s: 0, parent: 1 },
    ],
  };
  assert.equal(linkError(board), null);
  const next = structuredClone(board);
  next.tasks[0].s = 3;
  assert.match(dependencyError(board, next), /subtasks/);
  next.tasks[1].links = [{ v: 1, kind: "dependsOn", target: 1 }];
  assert.match(linkError(next), /cycle/);
});
for (const personal of [true, false])
  test(
    "Core work, Library and recovery " + (personal ? "personal" : "server"),
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage();
      page.on("pageerror", (e) => console.error(e.message));
      if (personal) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
      } else await signup(page, server.url);
      page.setDefaultTimeout(7000);
      const click = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .click();
      const go = (key, i) => page.evaluate(([k, v]) => go(k, v), [key, i]);
      const submit = async () => {
        await page.click(".screen button.primary");
        await synced(page);
      };
      await go("library", 0);
      await click("use:0");
      await page.selectOption(".screen [name=priority]", "1");
      await submit();
      const id = await page.evaluate(() => task().id);
      const editor = page.locator('[data-form="subtask"]');
      await click("subtask");
      assert.equal(await page.locator(".screen").count(), 0);
      assert.equal(await page.evaluate(()=>document.activeElement.name),"title");
      await page.keyboard.press("Escape");
      assert.equal(await editor.count(),0);
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.a),"subtask");
      await click("subtask");
      await editor.locator("[name=title]").fill("A small step");
      await editor.locator("summary").click();
      await editor.locator("[name=assignee]").selectOption("0");
      await editor.locator("[name=date]").fill("2027-04-01");
      await page.reload();
      await editor.waitFor();
      assert.equal(await editor.locator("[name=title]").inputValue(),"A small step");
      assert.equal(await editor.locator("[name=assignee]").inputValue(),"0");
      await editor.locator("[name=title]").press("Enter");
      await synced(page);
      assert.equal(await page.evaluate(()=>db.tasks[0].date),"2027-04-01");
      await click("subtask");
      await editor.locator("[name=title]").fill("Canceled step");
      await editor.getByRole("button",{name:"Cancel"}).click();
      assert.equal(await page.evaluate(()=>db.tasks.filter(r=>r.parent===task().id).length),1);
      assert.deepEqual(
        await page.evaluate(() => [
          task().priority,
          db.tasks[0].parent,
          db.tasks[0].owner,
        ]),
        [1, id, 0],
      );
      await page.selectOption("[data-change=priority]", "3");
      await synced(page);
      await page.click(".activity-history");
      await page.click('dialog button:text("Compare priority")');
      assert.match(await page.innerText("dialog"), /High/);
      await page.click("dialog .primary");
      await page.waitForFunction(() => task()?.priority === 1);
      await synced(page);
      await go("project", 1);
      await page.evaluate(() => action("bulk"));
      await page.locator('[data-change^="pick:"]').first().check();
      await click("bulkEdit");
      await page.selectOption(".screen [name=priority]", "0");
      await page.reload();
      await page.waitForSelector(".screen [name=due]");
      assert.equal(await page.inputValue(".screen [name=priority]"), "0");
      await page.fill(
        ".screen [name=due]",
        await page.evaluate(() => homeDate()),
      );
      await submit();
      await click("options");
      await page.selectOption("[data-change=taskFilter]", "1");
      await synced(page);
      await page.evaluate(() => action("saveview"));
      await page.fill(".screen [name=title]", "Incomplete");
      await submit();
      await click("clearTasks");
      await synced(page);
      await click("apply:0");
      await synced(page);
      assert.equal(await page.evaluate(() => projectPrefs().tasks), 1);
      await go("project", 6);
      await page.waitForSelector(".deadline-grid .scheduled button");
      await click("month:1");
      await page.reload();
      await page.waitForSelector(".deadline-grid");
      assert.equal(await page.evaluate(() => calendarOffset), 1);
      await click("month:0");
      await page.setViewportSize({ width: 390, height: 800 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.setViewportSize({ width: 1200, height: 850 });
      await go("library", 0);
      await click("archiveTemplate:0");
      await synced(page);
      await page.locator("summary").filter({ hasText: "Archive (" }).click();
      await click("restoreLibrary:0");
      await synced(page);
      await go("library", 2);
      await click("removeAction:0");
      await submit();
      await page.locator("summary").filter({ hasText: "Archive (" }).click();
      await click("restoreLibrary:0");
      await synced(page);
      assert.equal(await page.evaluate(() => db.removedActions.length), 0);
      await go("library", 3);
      await page.click("[aria-controls=skill-options]");
      await click("editSkill:example");
      await submit();
      const key = await page.evaluate(() => db.resources[0].id);
      await click("favorite:readSkill:" + key);
      await click("editSkill:" + key);
      await page.fill(".screen [name=body]", "A different version");
      await submit();
      await click("readSkill:" + key);
      await page.locator(".library-read summary").first().click();
      await click("restoreSkill:" + key + ":0");
      await submit();
      assert.equal(
        await page.evaluate(
          () =>
            db.resources.length === 1 &&
            db.resources[0].versions.length === 2 &&
            db.resources[0].body !== "A different version",
        ),
        true,
      );
      await click("removeSkill:" + key);
      await submit();
      await page.locator("summary").filter({ hasText: "Archive (" }).click();
      await click("restoreLibrary:0");
      await synced(page);
      await go("mine", 3);
      assert.ok(
        await page.evaluate(() =>
          commandResults("reviewing-release-notes").some(
            (r) => r.group === "Library",
          ),
        ),
      );
      if (personal) return;
      await go("settings", 4);
      await page.waitForFunction(() =>
        document.querySelector("vk-backups")?.textContent.includes("Verified"),
      );
      await page.evaluate(() => {
        session.saveBytes = 1024;
        visitSettings("maintenance", "");
      });
      await page.waitForSelector("vk-storage-status:has-text('Close to')");
      await page.waitForSelector("vk-backups:has-text('No verified database restore')");
      const folder = join(server.dir, "automatic-backups");
      const native = process.env.VERITAS_TEST_NATIVE && (process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE);
      if (native) {
        const run = (...args) => JSON.parse(execFileSync(native, args, {
          env: { PATH: "", HOME: server.dir, VERITAS_DATA: server.dir }, encoding: "utf8", timeout: 10000,
        }));
        const check = () => page.evaluate(() => api("backups", { verify: true }));
        const current = await check();
        assert.equal(current.error, false);
        const copy = join(folder, current.last + ".vknative");
        const info = run("verify", copy);
        const destination = join(server.dir, "restored");
        const restored = run("restore", copy, destination);
        assert.equal(restored.workspace, info.workspace);
        const recovered = new DatabaseSync(join(destination, "veritas-rust.sqlite"), { readOnly: true });
        try {
          assert.ok(recovered.prepare(
            "SELECT max(at) AS stamp FROM preview_identity_audit WHERE actor='operator' AND action='restore'",
          ).get().stamp > 0);
        } finally {
          recovered.close();
        }
        // Run the actual service clock. Supply nine previous daily archives
        // in order, then check the exact seven survivors and damaged latest copy.
        const days = [];
        for (let offset = 9; offset > 0; offset--) {
          const day = new Date(Date.parse(current.last) - offset * 86400000).toISOString().slice(0, 10);
          const name = day + ".vknative";
          days.push(name);
          const previous = join(folder, name);
          run("backup", previous);
          assert.equal(run("verify", previous).workspace, info.workspace);
          assert.equal((await check()).error, false);
        }
        assert.deepEqual((await readdir(folder)).sort(), [...days.slice(-6), current.last + ".vknative"]);
        await writeFile(copy, "invalid");
        assert.equal((await check()).error, true);
        assert.equal(await readFile(copy, "utf8"), "invalid");
      } else {
        const copy = join(folder, (await readdir(folder))[0]);
        verifyWorkspaceBackup(copy);
        restoreWorkspace(copy, join(server.dir, "restored"));
        const recovered = storage(join(server.dir, "restored"));
        try {
          assert.ok(recovered.lastRestore() > 0);
        } finally {
          recovered.close();
        }
        const run = automaticBackups(server.dir, { initial: () => false });
        for (let n = 1; n <= 9; n++)
          assert.equal(run(new Date(Date.UTC(2099, 0, n))).error, false);
        assert.equal((await readdir(folder)).length, 7);
        await writeFile(join(folder, "2099-01-09.json"), "invalid");
        assert.equal(run(new Date(Date.UTC(2099, 0, 9)), true).error, true);
      }
      await go("settings", 7);
      await page.click("vk-audit-log summary");
      const download = page.waitForEvent("download");
      await page.getByText("Export JSON", { exact: true }).click();
      assert.ok(
        JSON.parse(await readFile(await (await download).path(), "utf8"))
          .length,
      );
      await page.evaluate((id) => openTask(id), id);
      await synced(page);
      await page.context().setOffline(true);
      await page.selectOption("[data-change=priority]", "3");
      await page.waitForSelector(".sync-warning");
      await page.context().setOffline(false);
      await page.waitForSelector(".sync-warning", { state: "hidden" });
      await synced(page);
      assert.equal(
        await page.evaluate(
          async (id) =>
            (await api("state")).shared.tasks.find((t) => t.id === id).priority,
          id,
        ),
        3,
      );
    },
  );
