import test from "node:test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { launch, start, synced, signup, credentials } from "./support.js";
import { storage } from "../store.js";
import { recoveryLabel } from "../public/archive.js";

const sample = {
  id: 1,
  title: "Proofread issue",
  bin: "",
  p: 0,
  s: 0,
  type: 0,
  owner: -1,
  reviewer: -1,
  minutes: 0,
  date: "",
  desc: "",
  output: "",
  events: [],
  checks: [],
  sources: [{ name: "original.txt", bytes: "SGVsbG8=" }],
};
test("Archive deadline is fixed by storage, even across edits and invalid restore attempts", async (t) => {
  const server = await start();
  t.after(() => server.close());
  let now = Date.now();
  const db = storage(server.dir, () => now);
  t.after(() => db.close());
  const auth = await db.auth("setup", credentials);
  const user = () => db.session(auth.key);
  const read = () => db.read(user());
  const save = (data) =>
    db.write(user(), {
      ...read(),
      name: credentials.name,
      data: { ...read().prefs, ...data },
    });
  save({
    projects: ["One", "Two"],
    archived: [1],
    types: ["Content"],
    messages: [],
    templates: [],
    tasks: [{ ...sample, bin: "archive", archivedAt: now + 999999 }],
  });
  const data = read().shared;
  assert.equal(data.tasks[0].archivedAt, now);
  const restored = { ...sample, p: 1 };
  assert.throws(
    () => save({ ...data, tasks: [restored] }),
    /active destination/,
  );
  assert.throws(() => save({ ...data, tasks: [{ ...sample, p: 8 }] }));
  assert.throws(
    () => save({ ...data, tasks: [{ ...sample, sources: [] }] }),
    /attachments/,
  );
  data.tasks[0].archivedAt += 999999;
  save(data);
  assert.equal(read().shared.tasks[0].archivedAt, now);
  now += 30 * 86400000;
  const fresh = await db.auth("login", credentials);
  auth.key = fresh.key;
  assert.throws(() => save({ ...data, tasks: [sample] }), /expired/);
  assert.equal(read().shared.tasks[0].bin, "archive");
  assert.equal(
    recoveryLabel({ archivedAt: Date.now() - 31 * 86400000 }),
    "Recovery expired",
  );
  assert.equal(recoveryLabel({}), "No recorded deadline");
});

for (const personal of [true, false])
  test(
    "Recover once with original attachment and history on " +
      (personal ? "personal" : "team") +
      " board",
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const width = personal ? 320 : 1440;
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      await page.evaluate((item) => {
        db.systemTheme = true;
        db.projects.push("Publication");
        db.tasks.push(item);
        log(item, "Original activity");
        save();
        go("project");
        openTask(item.id);
      }, sample);
      await synced(page);
      const click = (a) => page.click('[data-a="' + a + '"]');
      await click("more");
      await click("archive");
      await synced(page);
      await page.evaluate(() => go("project", 3));
      assert.match(await page.innerText(".backlog-row"), /30 days left/);
      if (personal) {
        await click("open:1");
        await click("more");
        await click("restore");
      } else {
        await page.focus('[data-a="recoverTask:1"]');
        await page.keyboard.press("Enter");
      }
      assert.match(
        await page.innerText("dialog"),
        /Original project · My project/,
      );
      assert.equal(await page.inputValue("dialog select"), "0");
      await page.selectOption("dialog select", "1");
      if (process.env.ARCHIVE_DIR) {
        await mkdir(process.env.ARCHIVE_DIR, { recursive: true });
        await page.screenshot({
          path: process.env.ARCHIVE_DIR + "/restore-" + width + ".png",
        });
      }
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector("dialog").scrollWidth <=
            document.querySelector("dialog").clientWidth,
        ),
      );
      if (!personal) {
        await page.route(
          "**/api/save",
          async (route) => {
            const headers = await route.request().allHeaders();
            const rejected = await route.fetch({
              headers: { ...headers, "x-veritas-workspace": "different" },
            });
            assert.equal(rejected.status(), 404);
            await route.fetch();
            await route.abort();
          },
          { times: 1 },
        );
        await page.click("dialog .primary");
        await page.waitForSelector('dialog button:text("Retry")');
        assert.equal(await page.evaluate(() => db.tasks[0].bin), "archive");
      } else {
        await page.evaluate(async () => {
          const state = await api("state");
          const data = structuredClone(db);
          data.tasks[0].bin = "";
          const body = {
            revision: state.revision,
            workspace: "other",
            data,
            name: "Other",
          };
          try {
            await browserBoard.api("save", body);
            throw Error("Accepted wrong workspace");
          } catch (e) {
            if (e.status !== 409) throw e;
          }
        });
      }
      await page.evaluate(() => {
        const f = document.querySelector("dialog form");
        f.requestSubmit();
        f.requestSubmit();
      });
      await page.waitForFunction(() => page === "task" && p === 1 && id === 1);
      await synced(page);
      await page.reload();
      await page.waitForSelector("header");
      const tasks = await page.evaluate(() => db.tasks);
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].bin, "");
      assert.equal(tasks[0].p, 1);
      assert.equal(tasks[0].archivedAt, undefined);
      assert.deepEqual(tasks[0].sources, sample.sources);
      assert.deepEqual(
        tasks[0].events.map((e) => e[1]),
        [
          "Original activity",
          "Archived from My project",
          "Restored from My project to Publication",
        ],
      );
    },
  );

test("Bulk archive starts both deadlines and expiration leaves files in place", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(5000);
  await page.goto(server.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await page.evaluate((item) => {
    db.tasks.push(item, {
      ...structuredClone(item),
      id: 2,
      title: "Second issue",
    });
    save();
    go("project", 1);
    action("bulk");
  }, sample);
  await synced(page);
  for (const id of [1, 2]) await page.click('[data-change="pick:' + id + '"]');
  await page.click('[data-a="archiveMany"]');
  await page.click('[data-form="archiveMany"] .primary');
  await synced(page);
  await page.clock.setFixedTime(new Date(Date.now() + 31 * 86400000));
  await page.evaluate(() => go("project", 3));
  assert.equal(await page.locator(".backlog-row").count(), 2);
  assert.equal(await page.getByText(/Recovery expired/).count(), 2);
  assert.equal(await page.locator('[data-a^="recoverTask:"]').count(), 0);
  await page.click('[data-a="open:1"]');
  await page.click('[data-a="restore"]');
  assert.ok(await page.isDisabled("dialog .primary"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog", { state: "detached" });
  const result = await page.evaluate(async () => {
    const data = structuredClone(db);
    data.tasks[0].bin = "";
    try {
      await api("save", {
        revision: session.revision,
        data,
        name: db.people[me],
      });
    } catch (e) {
      return { message: e.message, tasks: (await api("state")).shared.tasks };
    }
  });
  assert.match(result.message, /expired/);
  assert.ok(
    result.tasks.every(
      (t) =>
        t.bin === "archive" && t.sources[0].bytes === sample.sources[0].bytes,
    ),
  );
});
