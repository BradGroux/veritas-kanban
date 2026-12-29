import test from "node:test";
import assert from "node:assert/strict";
import { planTasks } from "../public/reconcile.js";
import { launch, signup, start, synced } from "./support.js";

function scenario() {
  const base = {
    tasks: [
      {
        id: 1,
        p: 0,
        title: "Task",
        desc: "",
        owner: -1,
        reviewer: -1,
        s: 0,
        bin: "",
        events: [],
        checks: [
          ["A", false],
          ["B", false],
        ],
      },
      { id: 2, p: 0, events: [] },
      { id: 3, p: 0, events: [] },
    ],
    people: ["A", "B"],
    projects: ["Project"],
    accounts: [],
  };
  const local = structuredClone(base),
    latest = structuredClone(base);
  return {
    base,
    local,
    latest,
    mine: local.tasks[0],
    live: latest.tasks[0],
    plan: () => planTasks(base, local, latest, 0),
  };
}
test("Task reconciliation combines independent checklist, link, watcher, file and comment edits", () => {
  const { mine, live, plan } = scenario();
  const edge = (target) => ({ v: 1, kind: "dependsOn", target });
  Object.assign(mine, {
    links: [edge(2)],
    watchers: ["a"],
    sources: [{ name: "a" }],
    owner: 0,
  });
  Object.assign(live, {
    links: [edge(3)],
    watchers: ["b"],
    sources: [{ name: "b" }],
    date: "2027-01-01",
  });
  mine.checks[0][1] = true;
  live.checks[1][1] = true;
  mine.events.push([0, "mine", "today", "comment"]);
  live.events.push([1, "theirs", "today", "comment"]);
  const p = plan();
  assert.ok(p.changes.every((c) => !c.conflict));
  const result = p.build(p.changes).tasks[0];
  assert.deepEqual(result.checks, [
    ["A", true],
    ["B", true],
  ]);
  assert.deepEqual(result.links, [edge(3), edge(2)]);
  assert.deepEqual(result.watchers, ["b", "a"]);
  assert.deepEqual(
    result.events.map((e) => e[1]),
    ["theirs", "mine"],
  );
  assert.deepEqual(
    result.sources.map((f) => f.name),
    ["b", "a"],
  );
  assert.equal(result.owner, 0);
  assert.equal(result.date, "2027-01-01");
  assert.equal(live.events.length, 1);
});
test("Competing products preserve previous versions and stale deliveries or approvals need fresh review", () => {
  const { mine, live, base, plan } = scenario();
  base.tasks[0].output = "first";
  Object.assign(mine, { output: "mine", versions: ["first"] });
  Object.assign(live, { output: "theirs", versions: ["first"] });
  const p = plan();
  assert.ok(p.changes[0].conflict);
  assert.deepEqual(p.build(p.changes).tasks[0].versions, ["first", "theirs"]);
  assert.equal(p.build([]).tasks[0].output, "theirs");
  mine.requirements = [{ title: "brief", version: 1 }];
  assert.match(plan().blocked, /delivery/);
  mine.events.push([0, "Approved", "today", "decision"]);
  assert.match(plan().blocked, /review/);
});
test("Moving a checklist row requires review and opposing dependencies cannot introduce a cycle", () => {
  const { mine, live, latest, plan } = scenario();
  mine.checks.reverse();
  live.checks[0][1] = true;
  assert.ok(plan().changes[0].conflict);
  mine.links = [{ v: 1, kind: "dependsOn", target: 2 }];
  latest.tasks[1].links = [{ v: 1, kind: "dependsOn", target: 1 }];
  const p = plan();
  assert.throws(() => p.build(p.changes), /cycle/);
});
test("Bulk edits retain unrelated work and simultaneous creation allocates a separate ID", () => {
  const { local, latest, live, mine, plan } = scenario();
  mine.bin = local.tasks[1].bin = "archive";
  live.title = "changed";
  const p = plan();
  const result = p.build(p.changes.filter((c) => !c.conflict));
  assert.equal(result.tasks[0].title, "changed");
  assert.equal(result.tasks[0].bin, "");
  assert.equal(result.tasks[1].bin, "archive");
  local.tasks.unshift({ ...mine, id: 4, bin: "", title: "new local" });
  latest.tasks.unshift({ ...live, id: 4, title: "new remote" });
  const next = plan();
  assert.deepEqual(
    next
      .build(next.changes)
      .tasks.slice(0, 2)
      .map((t) => [t.id, t.title]),
    [
      [5, "new local"],
      [4, "new remote"],
    ],
  );
});

async function pair(t) {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  const a = await context.newPage(),
    b = await context.newPage();
  await signup(a, server.url);
  await a.click("header [data-a=new]");
  await a.fill(".screen [name=title]", "Release");
  await a.click(".screen .primary");
  await synced(a);
  await b.goto(server.url);
  await b.click('[data-a="open:1"]');
  await synced(b);
  return { a, b };
}
async function race(a, b, first, second) {
  const pause = Promise.withResolvers();
  await b.route(
    "**/api/save",
    async (route) => {
      await pause.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await b.evaluate(second);
    await a.evaluate(first);
    await synced(a);
  } finally {
    pause.resolve();
  }
}
test("An unrelated change is automatically retained on retry and both task comments survive", async (t) => {
  const { a, b } = await pair(t);
  await race(
    a,
    b,
    () => {
      task().owner = 0;
      log(task(), "Theirs", "comment");
      commit();
    },
    () => {
      task().date = "2027-06-01";
      log(task(), "Mine", "comment");
      commit();
    },
  );
  await synced(b);
  const taskRow = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(taskRow.owner, 0);
  assert.equal(taskRow.date, "2027-06-01");
  assert.deepEqual(
    taskRow.events.map((e) => e[1]),
    ["Theirs", "Mine"],
  );
});
test("A conflicting date requires explicit selection and preserves subsequent queued edits", async (t) => {
  const { a, b } = await pair(t);
  await race(
    a,
    b,
    () => {
      task().date = "2027-06-02";
      commit();
    },
    () => {
      task().date = "2027-06-01";
      commit();
      task().owner = 0;
      commit();
    },
  );
  const choice = b.getByLabel("Use my due date");
  assert.equal(await choice.isChecked(), false);
  assert.equal(await b.isDisabled("dialog .primary"), true);
  await choice.check();
  await b.click("dialog .primary");
  await synced(b);
  await b.waitForSelector("#app > aside:not([inert])");
  await b.getByRole("button", { name: "Library", exact: true }).first().click();
  await b.waitForSelector("header h1:text-is('Library')");
  const row = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(row.date, "2027-06-01");
  assert.equal(row.owner, 0);
});

test("Competing queued changes are reviewed in sequence before any writes", async (t) => {
  const { a, b } = await pair(t);
  await race(
    a,
    b,
    () => {
      task().date = "2027-06-02";
      task().handoff = "New note";
      commit();
    },
    () => {
      task().date = "2027-06-01";
      commit();
      task().handoff = "My note";
      commit();
    },
  );
  await b.getByLabel("Use my due date").check();
  await b.click("dialog .primary");
  const next = b.getByLabel("Use my handoff");
  assert.equal(await next.isChecked(), false);
  assert.equal(
    await a.evaluate(async () => (await api("state")).shared.tasks[0].date),
    "2027-06-02",
  );
  await next.check();
  await b.click("dialog .primary");
  await synced(b);
  const row = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(row.date, "2027-06-01");
  assert.equal(row.handoff, "My note");
});
test("A stale stage move shows a choice and never drops a competing blocker", async (t) => {
  const { a, b } = await pair(t);
  await race(
    a,
    b,
    () => {
      task().block = "Needs data";
      commit();
    },
    () => move(task(), 1),
  );
  const choice = b.getByLabel("Use my status");
  assert.equal(await choice.isChecked(), false);
  await choice.check();
  await b.click("dialog .primary");
  await synced(b);
  const row = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(row.s, 1);
  assert.equal(row.block, "Needs data");
});
test("Planning a backlog task after an intervening change requires confirmation and preserves the latest note", async (t) => {
  const { a, b } = await pair(t);
  await a.evaluate(() => {
    task().bin = "backlog";
    commit();
  });
  await synced(a);
  await b.waitForFunction(() => task().bin === "backlog");
  await b.evaluate(() => returnToBoard(task()));
  await b.fill("dialog [name=points]", "4");
  await a.evaluate(() => {
    task().handoff = "New note";
    commit();
  });
  await synced(a);
  await b.click("dialog .primary");
  await b.waitForSelector('dialog :text("confirm the destination")');
  await b.click("dialog .primary");
  await b.waitForSelector("dialog", { state: "detached" });
  const row = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(row.points, 4);
  assert.equal(row.handoff, "New note");
});

test("A competing work product keeps the other writer's version at phone width", async (t) => {
  const { a, b } = await pair(t);
  for (const page of [a, b]) await page.evaluate(() => action("output"));
  await b.fill("[data-form=output] textarea", "Mobile release notes");
  await a.fill("[data-form=output] textarea", "September release notes");
  await a.click("[data-form=output] .primary");
  await synced(a);
  await b.setViewportSize({ width: 320, height: 690 });
  await b.click("[data-form=output] .primary");
  const use = b.getByLabel("Use my work product", { exact: true });
  assert.equal(await use.isChecked(), false);
  assert.ok(
    await b
      .locator("dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  assert.match(await b.innerText("dialog"), /earlier version/);
  await use.check();
  await b.click("dialog .primary");
  await synced(b);
  const row = await b.evaluate(
    async () => (await api("state")).shared.tasks[0],
  );
  assert.equal(row.output, "Mobile release notes");
  assert.deepEqual(row.versions, ["September release notes"]);
});

test("Revoking membership during offline conflict review clears protected work on reconnect", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage();
  const editor = await browser.newPage();
  editor.setDefaultTimeout(12000);
  await signup(owner, server.url);
  await owner.click("header [data-a=new]");
  await owner.fill(".screen [name=title]", "Confidential rollout");
  await owner.click(".screen .primary");
  await synced(owner);
  const { code } = await owner.evaluate(() => api("invite", { label: "Editor" }));
  const { credentials } = await import("./support.js");
  await editor.goto(server.url);
  await editor.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    username: "editor", name: "Editor", password: credentials.password,
    confirm: credentials.password, code,
  })) await editor.fill("[name=" + key + "]", value);
  await editor.click(".gate .primary");
  await editor.click("text=I saved my key");
  await editor.click('[data-a="open:1"]');
  await synced(editor);
  const actor = await editor.evaluate(() => db.accounts[me].id);
  await owner.waitForFunction(() => db.accounts.length === 2);
  await race(owner, editor, () => {
    task().date = "2027-06-02";
    commit();
  }, () => {
    task().date = "2027-06-01";
    commit();
  });
  const choice = editor.getByLabel("Use my due date");
  await choice.check();
  await editor.context().setOffline(true);
  await editor.evaluate(() => live.close());
  await owner.evaluate(id => api("remove", { id }), actor);
  assert.ok(await choice.isChecked());
  await editor.context().setOffline(false);
  await editor.waitForSelector(".gate [name=username]");
  assert.equal(await editor.locator("dialog[open]").count(), 0);
  assert.doesNotMatch(await editor.innerText("body"), /Confidential rollout|2027-06-0[12]/);
  const row = await owner.evaluate(async () => (await api("state")).shared.tasks[0]);
  assert.equal(row.date, "2027-06-02");
});

test("Queued edits recheck links, stopped workflows and approval rules", () => {
  const edge = target => ({v:1,kind:"dependsOn",target});
  const archived=scenario();
  archived.mine.links=[edge(2)];
  archived.latest.tasks[1].bin="archive";
  assert.match(archived.plan().blocked,/linked task was archived/);
  for (const [change, expected] of [
    [s=>{s.mine.links=[edge(2)];s.latest.tasks[1].links=[edge(1)]},/cycle|circular|loop/i],
    [s=>{s.mine.s=1;s.live.procedure={};s.live.events=[[0,'Stopped',1,'work-cancelled']]},/Resume the workflow/],
    [s=>{s.mine.gate={approval:true,proof:0};s.latest.accounts=[{role:"member"}]},/Only an owner/],
  ]){
    const s=scenario();
    change(s);
    const plan=s.plan();
    assert.throws(()=>plan.build(plan.changes),expected);
  }
});

test('task cost merges with independent changes and competing amounts need review', () => {
  const { mine, live, plan } = scenario();
  mine.costCents = 0;
  live.title = 'Launch';
  const p = plan();
  assert.equal(p.build(p.changes).tasks[0].costCents, 0);
  live.costCents = 123;
  assert.ok(plan().changes.some(c => c.conflict));
});

test("A stale plan cannot be split into individual tasks or history fields", () => {
  for (const field of ["briefs", "planReceipts", "planUndos"]) {
    const { local, mine, live, plan } = scenario();
    live.reviewer = 1;
    mine[field] = [{ edition: 1 }];
    if (field === "planReceipts")
      local.tasks.unshift({ id: 4, title: "Check price", p: 0, events: [] });
    const result = plan();
    assert.match(result.blocked, /Preview work/);
    assert.equal(result.changes, undefined);
  }
  const { base, mine, live, plan } = scenario();
  for (const row of [base.tasks[0], mine, live])
    row.briefs = [{ edition: 1 }];
  mine.title = "Changed title";
  live.desc = "Remote description";
  assert.equal(plan().changes.length, 1);
});
