import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { credentials, launch, signup, start, synced } from "./support.js";

async function capture(page, file) {
  if (!process.env.DIAGNOSTICS_DIR) return;
  await mkdir(process.env.DIAGNOSTICS_DIR, { recursive: true });
  await page.screenshot({
    path: join(process.env.DIAGNOSTICS_DIR, file + ".png"),
    fullPage: true,
  });
}
async function inspect(page) {
  await page.evaluate(() => go("settings"));
  await page.click("[data-a=directory]");
  await page.fill("#settings-search", "connection diagnostics");
  await page.click('[data-a="directory:security"]');
  await page.press(".diagnostic-panel summary", "Enter");
  await page.waitForSelector("[data-seq]");
}
async function addTasks(page, count) {
  await page.evaluate((n) => {
    const offset = db.tasks.length;
    for (let i = 1; i <= n; i++)
      db.tasks.push({
        id: i + offset,
        title: "Review draft " + (i + offset),
        desc: "Private text",
        owner: -1,
        reviewer: -1,
        minutes: 0,
        type: 0,
        date: "",
        bin: "",
        p: 0,
        s: 0,
        events: [],
        checks: [],
        output: "",
      });
    commit();
  }, count);
  await synced(page);
}
for (const personal of [false, true])
  test(
    "Cursor paging, restart, recovery and task links on " +
      (personal ? "personal" : "signed-in") +
      " board",
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        colorScheme: personal ? "dark" : "light",
        viewport: personal
          ? { width: 390, height: 844 }
          : { width: 1280, height: 850 },
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(8000);
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      await addTasks(page, 1);
      await inspect(page);
      const cursor = page.locator("vk-diagnostics [readonly]");
      const first = await cursor.inputValue();
      assert.match(first, /\.1$/);
      assert.equal(await page.isVisible("[data-download]"), false);
      await page.click("[data-preview]");
      const preview = await page.textContent("[data-report] pre");
      const download = page.waitForEvent("download");
      await page.click("[data-download]");
      assert.equal(await readFile(await (await download).path(), "utf8"), preview);
      assert.deepEqual(JSON.parse(preview), {
        version: "7.0.0", build: "Web", mode: personal ? "personal" : "server",
        browserOnline: true, changeFeed: "connected", savePending: false, saveFailed: false,
      });
      assert.ok(!preview.includes(first) && !preview.includes("Private text"));
      const toggle = page.locator("[data-pause]");
      await toggle.press("Space");
      await addTasks(page, 60);
      assert.equal(await cursor.inputValue(), first);
      assert.equal(await page.locator("[data-seq]").count(), 1);
      await toggle.press("Space");
      await page.waitForSelector('[data-seq="61"]');
      const sequence = () =>
        page
          .locator("[data-seq]")
          .evaluateAll((rows) => rows.map((el) => Number(el.dataset.seq)));
      assert.deepEqual(
        await sequence(),
        Array.from({ length: 61 }, (_, i) => i + 1),
      );
      assert.doesNotMatch(
        await page.innerText("vk-diagnostics"),
        /Private text|Review draft/,
      );
      const apply = async (value) => {
        await page.fill("[name=cursor]", value);
        await page.press("[name=cursor]", "Enter");
      };
      await apply(first);
      await page.waitForSelector('[data-seq="61"]');
      assert.deepEqual(
        await sequence(),
        Array.from({ length: 60 }, (_, i) => i + 2),
      );
      await apply(first.slice(0, -1) + "invalid");
      await page.waitForSelector('vk-diagnostics b:text("Invalid position")');
      await apply("old-workspace.1");
      await page.waitForSelector('vk-diagnostics b:text("Position expired")');
      await page.click("[data-reset]");
      await page.waitForSelector('[data-seq="61"]');
      await toggle.click();
      assert(
        await cursor.evaluate(
          (el) =>
            el.scrollHeight <= el.clientHeight &&
            el.scrollWidth <= el.clientWidth,
        ),
      );
      await capture(page, personal ? "phone" : "desktop");
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await page.click('[data-seq="1"] a');
      await page.waitForSelector("article h1");
      assert.equal(await page.innerText("article h1"), "Review draft 1");
      await page.goBack();
      await page.waitForSelector('vk-diagnostics b:text("Paused")');
      await page.evaluate(() => {
        db.tasks[0].bin = "archive";
        commit();
      });
      await synced(page);
      await toggle.click();
      await page.waitForSelector('[data-seq="62"]');
      assert.equal(await page.locator('[data-seq="1"] a').count(), 0);
      assert.equal(await page.locator('[data-seq="62"] a').count(), 0);
      await toggle.click();
      await addTasks(page, 50);
      await toggle.click();
      await page.waitForSelector('[data-seq="112"]');
      assert.deepEqual(
        await sequence(),
        Array.from({ length: 100 }, (_, i) => i + 13),
      );
      assert.match(
        await page.innerText("vk-diagnostics"),
        /Showing 100 of 112/,
      );
      assert.deepEqual(errors, []);
    },
  );

test("A paused connection survives disconnect, catches up once and clears on removal", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage(),
    user = await browser.newPage();
  await signup(owner, host.url);
  await addTasks(owner, 1);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Reader" })).code,
  );
  user.setDefaultTimeout(9500);
  await user.goto(host.url);
  await user.click("[data-mode=join]");
  for (const [k, v] of Object.entries({
    ...credentials,
    name: "Reader",
    username: "reader",
    confirm: credentials.password,
    code,
  }))
    await user.fill("[name=" + k + "]", v);
  await user.click(".gate .primary");
  await user.click("text=I saved my key");
  await user.waitForSelector("header");
  await synced(user);
  await inspect(user);
  assert.equal(
    (
      await user.request.get(host.url + "/api/changes", {
        headers: { "X-Veritas-User": "previous-account" },
      })
    ).status(),
    401,
  );
  const id = await user.evaluate(() => db.accounts[me].id);
  await owner.reload();
  await owner.waitForSelector("header");
  await user.click("[data-pause]");
  await user.context().setOffline(true);
  await user.waitForSelector('vk-diagnostics b:text("Paused · Disconnected")');
  await addTasks(owner, 2);
  await user.context().setOffline(false);
  await user.waitForFunction(
    () => document.querySelector("vk-diagnostics b")?.textContent === "Paused",
  );
  assert.equal(await user.locator("[data-seq]").count(), 1);
  await user.click("[data-pause]");
  await user.waitForSelector('[data-seq="3"]');
  await user.context().setOffline(true);
  await user.waitForSelector('vk-diagnostics b:text("Disconnected")');
  await addTasks(owner, 1);
  await user.context().setOffline(false);
  await user.waitForSelector('[data-seq="4"]');
  assert.equal(await user.locator("[data-seq]").count(), 4);
  await user.click("[data-pause]");
  await owner.evaluate((id) => api("remove", { id }), id);
  await user.waitForSelector(".gate [name=password]");
  assert.equal(await user.locator("vk-diagnostics,[data-seq]").count(), 0);
  assert.equal(
    (await user.request.get(host.url + "/api/changes")).status(),
    401,
  );
});

test("offline reports contain only reviewed fields and expire on access changes", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await addTasks(page, 1);
  await inspect(page);
  await page.context().setOffline(true);
  await page.evaluate(() => {
    const panel = document.querySelector("vk-diagnostics");
    panel.current.raw = "qa@example.invalid /private/user Sensitive Name token123 https://example.invalid";
    window.veritasBuild = {number:12,channel:"store"};
  });
  const read = () => page.textContent("[data-report] pre");
  const handbook=await readFile(new URL("../../docs/v7/JOURNEYS.md",import.meta.url),"utf8");
  for (const [channel,name] of [["direct","Developer ID"],["store","Mac App Store"]]) {
    const guide=await page.evaluate(channel=>{
      window.veritasBuild={number:12,channel};
      return offlineHelp();
    },channel);
    assert.ok(guide.includes(name+" · Build 12 · Guide 7.0.0"));
    assert.ok(guide.includes("You can stop here."));
    assert.doesNotMatch(guide,/private|Sensitive|token123/);
  }
  for (const [code,stage] of Object.entries({"SETUP-01":"setup","GIT-01":"setup","SPACE-01":"checkout","SPACE-02":"results","SYNC-01":"connection","RESTORE-01":"restore","RUN-01":"execution"})) {
    await page.selectOption("[data-symptom]",code);
    assert.equal(await read(),"");
    const [label,,instructions]=await page.evaluate(code=>recoveryTopic(code),code);
    assert.ok(handbook.includes("| "+code+" | "+label+" |"));
    assert.equal(await page.textContent("[data-fix]"),instructions);
    assert.ok((await page.evaluate(()=>offlineHelp())).includes(label+" · "+code+"</summary><p>"+instructions));
    await page.evaluate(code=>{
      window.removedTopic=offlineFixes[code];
      delete offlineFixes[code];
      document.querySelector("[data-symptom]").dispatchEvent(new Event("change"));
    },code);
    assert.match(await page.textContent("[data-fix]"),/Keep your current work/);
    assert.ok(!(await page.evaluate(()=>offlineHelp())).includes(code));
    await page.evaluate(code=>{offlineFixes[code]=window.removedTopic},code);
    await page.selectOption("[data-symptom]",code);
    await page.click("[data-preview]");
    const report=JSON.parse(await read());
    assert.deepEqual(Object.keys(report).sort(),["version","mode","build","symptom","stage","browserOnline","changeFeed","savePending","saveFailed"].sort());
    assert.equal(report.symptom,code);
    assert.equal(report.stage,stage);
    assert.equal(report.build,"Mac App Store · Build 12");
    assert.equal(report.browserOnline,false);
    for(const [field,value] of Object.entries(report))
      assert.ok(!/private|example|Sensitive|token123|Private text/.test(String(value)),field);
  }
  const preview=await read();
  const downloaded=page.waitForEvent("download");
  await page.click("[data-download]");
  assert.equal(await readFile(await (await downloaded).path(),"utf8"),preview);
  await page.click("[data-discard]");
  assert.equal(await read(),"");
  for (const key of ["workspace","role","id"]) {
    await page.click("[data-preview]");
    assert.ok((await read()).length);
    await page.evaluate(key=>{
      const target=key==="workspace"?session:session.accounts[me];
      const old=target[key];
      target[key]="different";
      document.querySelector("[data-download]").click();
      target[key]=old;
    },key);
    assert.equal(await read(),"");
  }
});
