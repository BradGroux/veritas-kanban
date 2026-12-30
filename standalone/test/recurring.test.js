import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { backupWorkspace, restoreWorkspace, storage } from "../store.js";
import { intervals } from "../public/recurrence.js";
import { credentials, signup, start, synced } from "./support.js";

test("Schedules, sampled queues and reports commit once, survive restart and respect permissions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "vk-rules-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  let now = Date.now();
  let db = storage(root, () => now);
  t.after(() => db.close());
  let { key } = await db.auth("setup", credentials);
  const owner = () => db.session(key);
  const state = () => db.read(owner());
  const update = (change) => {
    const { shared, prefs, revision, version } = state();
    const data = shared ?? {
      projects: ["Studio", "Elsewhere"],
      types: ["Planning"],
      tasks: [],
      messages: [],
      templates: [],
    };
    change(data);
    db.write(owner(), {
      data: { ...prefs, ...data },
      name: credentials.name,
      revision,
      version,
    });
  };
  update(() => {});
  const command = (input, user = owner()) =>
    db.recurring(user, { revision: state().revision, ...input });
  const task = {
    action: "add",
    project: 0,
    title: "Standup",
    kind: "task",
    frequency: "daily",
  };
  const code = db.admin(owner(), "invite", { label: "Eli" }).code;
  const member = await db.auth("join", {
    ...credentials,
    username: "eli",
    code,
  });
  const teammate = () => db.session(member.key);
  assert.throws(() => command(task, teammate()), { status: 403 });
  assert.throws(() => command({ ...task, revision: -1 }), { status: 409 });
  assert.throws(() => command({ ...task, frequency: "seconds" }), {
    status: 400,
  });
  command(task);
  command({ ...task, kind: "report", title: "Progress", frequency: "weekly" });
  assert.throws(() => update((board) => (board.recurring = [])), {
    status: 403,
  });
  const sql = new DatabaseSync(join(root, "veritas.sqlite"));
  sql.exec(
    "CREATE TRIGGER no_output BEFORE UPDATE ON board BEGIN SELECT RAISE(ABORT,'blocked'); END",
  );
  assert.throws(() => db.recurring(), /blocked/);
  assert.equal(db.history({ task: 1 }).rows.length, 0);
  sql.exec("DROP TRIGGER no_output");
  sql.close();
  const second = storage(root, () => now);
  try {
    assert(db.recurring());
    assert.equal(second.recurring(), false);
  } finally { second.close(); }
  assert.equal(db.history({ task: 1 }).rows[0].actor, owner().id);
  assert.equal(db.activity({ actor: "system" }).rows[0].origin, "system");
  assert.equal(db.activity({ actor: owner().id }).rows.length, 0);
  assert.equal(state().shared.tasks[0].owner, -1);
  assert.equal(state().shared.tasks[0].reviewer, -1);
  assert.equal(state().shared.messages.length, 1);
  assert.match(state().shared.messages[0][1], /Scheduled report/);
  assert.equal(state().shared.messages[0][3], 1);
  command({ ...task, kind: "queue", stage: 0, threshold: 1, title: "Intake" });
  assert(db.recurring());
  assert.match(state().shared.messages[1][1], /Queue monitor/);
  assert.equal(db.recurring(), false);
  update((b) => (b.tasks[0].s = 1));
  assert(db.recurring());
  update((b) => (b.tasks[0].s = 0));
  assert(db.recurring());
  assert.equal(state().shared.messages.length, 3);
  const id = state().shared.recurring[0].id;
  command({ action: "pause", id });
  now += intervals.daily * 2;
  key = (await db.auth("login", credentials)).key;
  assert.equal(db.recurring(), false);
  command({ action: "resume", id });
  assert.equal(db.recurring(), false);
  db.close();
  now += intervals.daily * 33;
  db = storage(root, () => now);
  const login = await db.auth("login", credentials);
  assert(db.recurring());
  assert.equal(db.recurring(), false);
  const after = db.read(db.session(login.key)).shared;
  assert.equal(after.tasks.length, 2);
  assert.equal(after.messages.length, 4);
  assert(after.recurring[0].next > now);
  const copy = join(root, "backup.json"),
    dest = join(root, "restore");
  backupWorkspace(root, copy);
  restoreWorkspace(copy, dest);
  const restored = storage(dest, () => now + intervals.weekly);
  assert.equal(restored.recurring(), false);
  assert.equal(restored.activity({ actor: "system" }).rows.length, 2);
  restored.close();
  const actor = db.session(login.key);
  const user = await db.auth("login", { ...credentials, username: "eli" });
  const person = db.session(user.key);
  db.admin(actor, "role", { id: person.id, role: "admin" });
  const admin = db.session(user.key);
  db.recurring(admin, { ...task, revision: db.read(actor).revision });
  db.admin(actor, "role", { id: person.id, role: "viewer" });
  assert.throws(
    () => db.recurring(admin, { ...task, revision: db.read(actor).revision }),
    { status: 403 },
  );
  assert.equal(db.read(actor).shared.recurring.at(-1).paused, true);
  assert.equal(db.recurring(), false);
});

for (const personal of [false, true])
  test(
    "Recurring work from Settings in " +
      (personal ? "a personal board" : "a signed-in workspace"),
    async (t) => {
      const host = await start({ VERITAS_MODEL_URL: "http://127.0.0.1:1" });
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: personal
          ? { width: 390, height: 844 }
          : { width: 1280, height: 820 },
        timezoneId: "America/Chicago",
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      await page.evaluate(() => go("settings"));
      await page.click("[data-a=directory]");
      for (const label of [
        "scheduled work",
        "queue monitors",
        "scheduled reports",
      ]) {
        await page.fill("#settings-search", label);
        assert.equal(
          await page.locator('[data-a="directory:scheduler"]').count(),
          1,
        );
      }
      await page.click('[data-a="directory:scheduler"]');
      const add = async (kind, name) => {
        await page.click(".schedule-editor > summary");
        await page.selectOption("[name=kind]", kind);
        if (!personal && kind === "task") {
          await page.selectOption("[name=executor]", "Veritas");
          assert.match(await page.locator("[data-outcome]").innerText(), /for Veritas/);
        } else assert.equal(await page.locator("[name=executor]").isVisible(), false);
        await page.fill("[name=title]", name);
        await page.press("[name=title]", "Enter");
        await page.getByRole("switch", { name: "Run " + name }).waitFor();
      };
      await add("task", "Daily review");
      await add("report", "Board totals");
      await add("queue", "Intake");
      for (const [title, trigger, next] of [
        ["Daily review", /UTC/, /Create task ·/],
        ["Board totals", /UTC/, /Post report ·/],
        ["Intake", /≥/, /Post when the threshold|Waiting for the queue/],
      ]) {
        const section = page.locator("section.sectionhead").filter({
          has: page.getByRole("heading", { name: title, exact: true }),
        });
        const text = await section.innerText();
        assert.match(text, trigger);
        assert.match(text, next);
        assert.ok(await section.getByRole("switch").isChecked());
      }
      assert.equal(await page.evaluate(() => db.recurring[0].executor), personal ? undefined : "Veritas");
      const toggle = page.getByRole("switch", { name: "Run Intake" });
      await toggle.press("Space");
      await page.waitForFunction(() => db.recurring[2].paused);
      if (!personal) await host.restart();
      await page.reload();
      await page.waitForFunction(
        () =>
          typeof db !== "undefined" &&
          db.tasks.length === 1 &&
          db.messages.length === 1,
      );
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await page.evaluate(() => db.tasks[0].executor ?? null), personal ? null : "Veritas");
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      if (process.env.RECURRING_DIR) {
        await mkdir(process.env.RECURRING_DIR, { recursive: true });
        await page.screenshot({
          path: join(
            process.env.RECURRING_DIR,
            (personal ? "phone" : "host") + ".png",
          ),
          fullPage: true,
        });
      }
      await toggle.click();
      await page.waitForFunction(() => !db.recurring[2].paused);
      await page.waitForFunction(
        () => typeof db !== "undefined" && db.messages.length === 2,
        null,
        { timeout: 24000 },
      );
      await toggle.click();
      await page.waitForFunction(() => db.recurring[2].paused);
      await page.click('[data-a^="removeSchedule:"]');
      await page.waitForFunction(() => db.recurring.length === 2);
      assert.equal(await page.evaluate(() => db.tasks.length), 1);
      await page.locator('[data-a^="schedulePosts:"]').first().click();
      const recurringText = await page.innerText("main");
      assert.match(recurringText, /Queue monitor/);
      assert.match(recurringText, /Scheduled report/);
      await page.evaluate(() => visitSettings("scheduler", ""));
      await page.click(".schedule-editor > summary");
      await page.selectOption("[name=kind]", "checks");
      await page.selectOption("[name=zone]", "Asia/Tokyo");
      await page.fill("[name=first]", "2031-03-02T10:30");
      await page.fill("[name=title]", "Open items");
      const preview = (await page.innerText("[data-upcoming]")).split(" · ")[1];
      assert.match(preview, /10:30/);
      await page.press("[name=title]", "Enter");
      const saved = page.locator("section.sectionhead").filter({ hasText: "Open items" });
      await page.getByRole("switch", { name: "Run Open items" }).waitFor();
      const detail = await saved.innerText();
      assert.match(detail, /Asia\/Tokyo/);
      assert.ok(detail.includes(preview), detail);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
    },
  );

test("project update draft settings persist on shared and offline boards", async t=>{
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  for(const personal of [true,false]){
    const page=await browser.newPage({viewport:{width:personal?390:1200,height:850},colorScheme:personal?'dark':'light'});
    page.setDefaultTimeout(4500);
    if(personal){
      await page.goto(host.url+'/?personal');
      await page.waitForSelector('header');
      await synced(page);
      await page.context().setOffline(true);
    }else await signup(page,host.url);
    await page.evaluate(()=>action('project'));
    await page.fill('.screen [name=title]', 'Launch team');
    await page.click('.screen .primary');
    await synced(page);
    await page.evaluate(()=>visitSettings('scheduler',''));
    await page.locator('.schedule-editor > summary').press('Enter');
    const f=page.locator('.schedule-editor form');
    await f.locator('[name=kind]').selectOption('update');
    await f.locator('[data-report-projects] summary').press('Enter');
    const extra = f.locator('[name=include]:visible').first();
    const other = Number(await extra.getAttribute('value'));
    assert.equal((await extra.boundingBox()).width,18);
    await extra.press('Space');
    await f.getByLabel('Audience').selectOption('Leadership');
    await f.getByLabel('Activity period').selectOption('30');
    await f.getByLabel('Repeat').selectOption('weekly');
    await f.locator('[name=title]').fill('Launch progress');
    await f.getByText(/Nothing is sent/).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await f.getByRole('button',{name:'Add schedule'}).press('Enter');
    await page.getByRole('switch',{name:'Run Launch progress'}).waitFor();
    const rule=await page.evaluate(async()=>(await api('state')).shared.recurring.at(-1));
    assert.deepEqual(rule.include,[other]);
    assert.notEqual(rule.project,other);
    assert.deepEqual([rule.audience,rule.days,rule.frequency],['Leadership',30,'weekly']);
    if(personal){
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForFunction(()=>db.tasks.some(t=>t.title==='Launch progress'));
      const task=await page.evaluate(()=>db.tasks.find(t=>t.title==='Launch progress'));
      assert.match(task.output,/Leadership · As of/);
      assert.match(task.output,/Combined totals for 2 projects/);
      const {makeBackup}=await import('../public/personal-backup.js');
      await page.evaluate(()=>visitSettings('maintenance',''));
      const pending=page.waitForEvent('download');
      await page.getByRole('button',{name:'Download personal backup'}).click();
      const {state}=JSON.parse(await readFile(await (await pending).path(),'utf8'));
      assert.deepEqual(state.shared.recurring.at(-1).include,[other]);
      state.shared.recurring.at(-1).include=[state.shared.projects.length];
      await assert.rejects(makeBackup(state), /Invalid personal backup/);
    }
    await page.close();
  }
});

test('task costs retain zero and unknown separately on team and personal boards in both themes', async t => {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  for (const personal of [true,false]) {
    const p=await browser.newPage({viewport:{width:1180,height:780}});
    p.setDefaultTimeout(4000);
    if (personal) {
      await p.goto(host.url+'/?personal');
      await p.waitForSelector('header');
    } else await signup(p,host.url);
    await p.click('header [data-a=new]');
    await p.fill('.screen [name=title]','Launch');
    await p.getByRole('button',{name:'Create task',exact:true}).last().click();
    await synced(p);
    for (const dark of [false,true]) {
      await p.evaluate(d=>{if(isDark(db)!==d)action('theme');openTask(1)},dark);
      const cost=p.getByLabel('Cost (USD)',{exact:true});
      for(const [value,expected] of [['3,14',314],['0',0],['-1',0],['',null],['9.85',985]]) {
        await cost.fill(value);
        await cost.press('Tab');
        await synced(p);
        assert.equal(await p.evaluate(()=>db.tasks[0].costCents),expected);
      }
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await p.reload();
      await p.waitForSelector('header');
      assert.equal(await p.evaluate(()=>db.tasks[0].costCents),985);
    }
    await p.close();
  }
});
