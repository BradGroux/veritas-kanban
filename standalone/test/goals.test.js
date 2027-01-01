import { browserFor } from "./browser-fixture.js";
import { recordedResult } from "../public/history.js";
import { evidenceState } from "../public/gates.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative } from "node:path";
import { boardAccounts, readPrivateFixture, submitLogin, start, signup, synced, credentials, openBoard } from "./support.js";
import {
  goalError,
  projectGoals,
  evidenceTrail,
  repeatedFailures,
} from "../public/goals.js";
import { storage, backupWorkspace, restoreWorkspace } from "../store.js";
const event = (actor, kind, fields) => ({
  id: crypto.randomUUID(),
  actor,
  kind,
  at: Date.now(),
  task: 1,
  ...fields,
});
test("Check evidence cannot be relabeled or recorded for the wrong objective", () => {
  const actor = crypto.randomUUID(),
    create = event(actor, "create", { title: "Ship" }),
    goal = create.id;
  const add = event(actor, "add", { goal, method: "Test", title: "Run test" });
  const record = event(actor, "record", {
    goal,
    check: add.id,
    note: "Suite green",
    outcome: "Passed",
    revision: 1,
    edition: 1,
  });
  const old = { tasks: [{ id: 1, p: 0 }], goalEvents: [create, add] };
  const submit = (row, b = old) =>
    goalError(b, { ...b, goalEvents: [...b.goalEvents, row] }, actor);
  assert.equal(submit(record), undefined);
  for (const bad of [
    { revision: 0 },
    { edition: 2 },
    { task: 2 },
    { actor: crypto.randomUUID() },
    { note: " " },
    { outcome: "OK" },
    { continue: true },
    { check: goal },
    { id: add.id },
  ])
    assert.ok(submit({ ...record, ...bad }));
  assert.ok(submit(record, { ...old, tasks: [{ id: 1, bin: "archive" }] }));
  assert.ok(submit({ ...record, source: 0 }));
  assert.ok(submit({ ...record, references: { Test: "javascript:alert(1)" } }));
  assert.ok(
    submit({ ...record, references: { Build: "https://user:pw@example.org" } }),
  );
  const saved = { ...old, goalEvents: [create, add, record] };
  assert.ok(goalError(saved, old, actor));
  assert.ok(
    goalError(
      saved,
      { ...saved, goalEvents: [create, add, { ...record, note: "changed" }] },
      actor,
    ),
  );
  const revised = event(actor, "revise", { title: "Ship again", goal });
  const g = projectGoals([...saved.goalEvents, revised]).get(goal);
  assert.equal(
    evidenceState(old.tasks[0], g, g.checks.get(add.id), [
      { id: actor, role: "member" },
    ]),
    "Needs recheck",
  );
  assert.equal(g.checks.get(add.id).results[0].objective, "Ship");
  assert.ok(
    submit(
      { ...record, id: crypto.randomUUID() },
      { ...saved, goalEvents: [...saved.goalEvents, revised] },
    ),
  );
});
for (const personal of [true, false])
  test(
    "Shared objective, independent checks and retained evidence on " +
      (personal ? "phone" : "desktop"),
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        colorScheme: personal ? "dark" : "light",
        viewport: { width: personal ? 320 : 1440, height: 900 },
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (/\/api\/agent|\/api\/run/.test(r.url())) errors.push(r.url());
      });
      t.after(() => assert.deepEqual(errors, []));
      await openBoard(page, server.url, personal);
      const press = async (selector, i = 0) => {
        await page.locator(selector).nth(i).press("Enter");
        await synced(page);
      };
      const act = (a, i) => press('[data-a^="' + a + '"]:visible', i);
      const screen = page.locator(":is(.screen,.task-editor) form");
      const submit = () => press(":is(.screen,.task-editor) .primary");
      const goals = async () => {
        await act("taskSections");
        await act("section:Goals");
      };
      const edit = async (kind, title, i = 0, method) => {
        await act("goal:" + kind, i);
        await screen.locator("[name=title]").fill(title);
        if (method) await screen.locator("[name=method]").selectOption(method);
        await submit();
      };
      const record = async (i, note, outcome = "Passed") => {
        await act("goal:record", i);
        await screen.locator("[name=outcome]").selectOption(outcome);
        await screen.locator("[name=note]").fill(note);
        if (i === 1 && outcome === "Passed") {
          await screen.locator("details summary").press("Enter");
          await screen.locator("[name=source]").selectOption("0");
          for (let k = 0; k < 4; k++)
            await screen
              .locator("[name=ref" + k + "]")
              .fill("https://example.org/check/" + k);
        }
        await submit();
      };
      for (const title of ["Draft announcement", "Fix sign-up form"]) {
        await page.evaluate(() => action("new"));
        await screen.locator("[name=title]").fill(title);
        await submit();
      }
      await page.evaluate(() => openTask(1));
      await goals();
      await edit("create", "Readers can register for Friday");
      await edit("add", "Review the date and link");
      await edit("add", "Verify the signup form", 0, "Test");
      await record(0, "Eli reviewed Friday’s invitation and link.");
      const status = () =>
        page.locator(".goal-check > .wrap strong").allTextContents();
      assert.deepEqual(await status(), ["Passed", "Open"]);
      await act("goal:attach");
      await screen.locator("[name=target]").selectOption("2");
      await submit();
      await press('.task-goals [data-a="open:2"]');
      assert.deepEqual(await status(), ["Open", "Open"]);
      await act("section:Plan");
      await act("output");
      await screen.locator("[name=text]").fill("Registration form v1");
      await submit();
      await record(1, "npm test — registration rejected", "Failed");
      assert.deepEqual(await status(), ["Open", "Failed"]);
      await act("section:Results");
      const image = await page.screenshot();
      const chooser = page.waitForEvent("filechooser");
      await act("chooseSource");
      await (
        await chooser
      ).setFiles({
        name: "registration.png",
        mimeType: "image/png",
        buffer: image,
      });
      await page.waitForSelector('[data-a="source:0"]');
      await synced(page);
      await act("section:Plan");
      await record(1, "npm test — 3 passed");
      await act("section:Results");
      const trail = page.locator(".verification");
      const trailText = await trail.innerText();
      assert.match(
        trailText,
        /Missing result[\s\S]*Attempt 2[\s\S]*Superseded · Failed[\s\S]*Attempt 1/,
      );
      assert.doesNotMatch(trailText, /Eli reviewed/);
      const attempts = trail.locator("[data-result]");
      assert.equal(
        await attempts.last().locator('a[target="_blank"], button').count(),
        0,
      );
      assert.equal(
        await attempts.first().locator('a[target="_blank"]').count(),
        4,
      );
      const download = page.waitForEvent("download");
      await attempts.first().locator("button").press("Enter");
      assert.deepEqual(await readFile(await (await download).path()), image);
      await attempts.first().getByText("View goal and check").press("Enter");
      await page.waitForSelector(".goal-check:focus");
      await page.locator(".goal-check:focus summary").press("Enter");
      await page.getByText("Attempt 2", { exact: true }).press("Enter");
      await page.waitForSelector("[data-result]:focus");
      assert.match(await page.innerText("[data-result]:focus"), /3 passed/);
      await press(".verification summary");
      assert.match(await trail.innerText(), /Registration form v1/);
      if (process.env.TRAIL_DIR) {
        await mkdir(process.env.TRAIL_DIR, { recursive: true });
        await trail.screenshot({
          path: join(process.env.TRAIL_DIR, personal ? "320.png" : "1440.png"),
        });
      }
      await act("output");
      await screen.locator("[name=text]").fill("New version");
      await submit();
      assert.match(
        await trail.innerText(),
        /Stale · Passed[\s\S]*work product changed/,
      );
      await page.evaluate(() => {
        task().requirements = [{ title: "Launch review", version: null }];
        commit();
      });
      await synced(page);
      for (const label of ["Pending delivery · Launch review", "Missing result", "Stale · Passed", "Superseded · Failed"])
        assert.ok((await trail.innerText()).includes(label), label);
      assert.equal(await trail.getByText("Developer details").count(), 0);
      await press(".verification summary");
      assert.match(await trail.innerText(), /Registration form v1/);
      await goals();
      await record(0, "Verified the event date against the calendar.");
      await act("section:Results");
      const human = attempts.filter({ hasText: "Verified the event date" });
      assert.match(await human.innerText(), /Human review recorded by/);
      const screenshot = attempts.filter({ hasText: "3 passed" });
      assert.match(await screenshot.innerText(), /Stale · Passed/);
      assert.equal(await screenshot.getByRole("button", {name:"registration.png"}).count(), 1);
      for (const [index, label] of ["Commit", "Pull request", "Test", "Build"].entries()) {
        const ref = screenshot.getByRole("link", {name: label + " · example.org"});
        assert.equal(await ref.getAttribute("href"), "https://example.org/check/" + index);
      }
      assert.equal(await attempts.count(), 3);
      const rows = await attempts.evaluateAll(nodes => nodes.map(node => ({
        id: node.dataset.result,
        title: node.querySelector("strong").textContent,
        label: node.querySelector("small").textContent.split(" · ")[0],
      })));
      for (const row of rows) {
        const target = trail.locator('[data-result="' + row.id + '"]');
        const expected = await page.evaluate(id => {
          const { result: r, author, artifact, status } = goalModel.evidenceTrail(db,task().id)
            .find(entry => entry.result.id === id);
          return {
            byline: "Attempt " + r.attempt + " · " + r.method + " recorded by " + author + " · " + new Date(r.at).toLocaleString(),
            status: status === r.outcome ? status : status + " · " + r.outcome,
            artifact,
          };
        },row.id);
        assert.equal(await target.locator("small").first().innerText(), expected.byline);
        assert.equal(await target.locator(".wrap > span").first().innerText(), expected.status);
        const details = target.locator("details").filter({hasText:"View work product"});
        if (!(await details.evaluate(el => el.open))) await details.locator("summary").press("Enter");
        assert.equal(await details.locator("p").innerText(),expected.artifact);
        assert.ok(!(await target.innerText()).includes(row.id));
        await target.getByText("View goal and check").press("Enter");
        const check = page.locator(".goal-check:focus");
        assert.ok((await check.innerText()).includes(row.title));
        await check.locator("summary").press("Enter");
        await page.getByText(row.label, { exact: true }).filter({visible:true}).press("Enter");
        await page.waitForSelector("[data-result]:focus");
        assert.equal(await page.getAttribute("[data-result]:focus", "data-result"), row.id);
      }
      await goals();
      await edit("edit", "Review the date, time and link");
      assert.deepEqual(await status(), ["Needs recheck", "Needs recheck"]);
      await page.reload();
      await page.waitForSelector("header");
      await page.evaluate(() => openTask(1));
      assert.deepEqual(await status(), ["Needs recheck", "Open"]);
      await press(".goal-check summary");
      assert.match(
        await page.locator(".goal-check .note").first().innerText(),
        /Eli reviewed.*[\s\S]*Check v1 · Review the date and link/,
      );
      await page.locator(".task-goals").evaluate((el) => el.scrollIntoView());
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.GOAL_DIR) {
        await mkdir(process.env.GOAL_DIR, { recursive: true });
        await page.screenshot({
          path: join(
            process.env.GOAL_DIR,
            personal ? "phone.png" : "desktop.png",
          ),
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
      await act("section:Goals");
      await edit("revise", "Readers can register for Monday");
      assert.deepEqual(await status(), ["Needs recheck", "Open"]);
      await act("goal:detach");
      await submit();
      assert.equal(await page.locator(".goal-item").count(), 0);
      await act("goal:join");
      await screen.locator("[name=target]").selectOption({ index: 1 });
      await submit();
      assert.deepEqual(await status(), ["Needs recheck", "Open"]);
      assert.deepEqual(
        await page.evaluate(() => db.tasks.map((t) => [t.s, t.checks.length])),
        [
          [0, 0],
          [0, 0],
        ],
      );
      if (!personal) {
        const file = join(server.dir, "goals.json"),
          dest = join(server.dir, "restored");
        const native = process.env.VERITAS_TEST_NATIVE;
        let restored = { dir: dest };
        let code;
        if (native) {
          const vk = process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE;
          const run = (data, ...args) => JSON.parse(execFileSync(vk, args, {
            env: { PATH: "", HOME: server.dir, VERITAS_DATA: data }, encoding: "utf8", timeout: 10_000,
          }));
          run(server.dir, "backup", file);
          run(server.dir, "restore", file, dest);
          const { keyFile } = run(dest, "reset", credentials.username);
          const within = relative(dest, keyFile);
          assert.ok(within && !within.startsWith("..") && !isAbsolute(within));
          code = readPrivateFixture(keyFile).trim();
          restored = await start({ VERITAS_DATA: dest });
        } else {
          backupWorkspace(server.dir, file);
          restoreWorkspace(file, dest);
          const db = storage(dest);
          try {
            code = db.operatorReset(credentials.username);
          } finally {
            db.close();
          }
        }
        try {
          const accounts = await boardAccounts(t, restored);
          const owner = await accounts.auth("recover", { ...credentials, code, password: "replacement test phrase 1956" });
          const state = await accounts.read(owner);
          assert.equal(state.shared.goalEvents.length, 12);
          const altered = structuredClone(state.shared);
          altered.tasks.find((t) => t.id === 2).sources[0].bytes = "YWJj";
          await assert.rejects(async () => accounts.write(owner, {
            ...state, name: credentials.name, data: { ...altered, ...state.prefs },
          }), /exact file/);
          const forged = structuredClone(state.shared);
          forged.goalEvents[0].title = "Rewrite";
          await assert.rejects(async () => accounts.write(owner, {
            ...state, name: credentials.name, data: { ...forged, ...state.prefs },
          }), /prior goal evidence/);
          const invite = await accounts.admin(owner, "invite", { label: "Reader" });
          const reader = await accounts.auth("join", { ...credentials, username: "reader", code: invite.code });
          await accounts.admin(owner, "role", { id: reader.actor, role: "viewer" });
          const current = await accounts.read(reader);
          const added = event(reader.actor, "create", { title: "Unapproved" });
          const data = {
            ...current.shared,
            ...current.prefs,
            goalEvents: [...current.shared.goalEvents, added],
          };
          await assert.rejects(async () => accounts.write(reader, { ...current, name: credentials.name, data }), { status: 403 });
          await assert.rejects(async () => accounts.write(owner, {
            ...state, revision: state.revision - 1, name: credentials.name, data,
          }), { status: 409 });
        } finally {
          await restored.close?.();
        }
      }
    },
  );

test("A withdrawn document cannot resolve through another task or an old board reference", () => {
  const actor = crypto.randomUUID(),
    create = event(actor, "create", { title: "Publish" }),
    goal = create.id;
  const add = event(actor, "add", {
    goal,
    method: "Artifact",
    title: "Inspect",
  });
  const task = { id: 1, p: 0, output: "Original" },
    board = {
      tasks: [task, { id: 2, p: 0, output: "Other" }],
      accounts: [{ id: actor, role: "member" }],
      goalEvents: [
        create,
        add,
        event(actor, "record", {
          goal,
          check: add.id,
          note: "Complete",
          outcome: "Passed",
          revision: 1,
          edition: 1,
          product: 1,
        }),
      ],
    };
  assert.equal(evidenceTrail(board, 1)[0].artifact, "Original");
  assert.deepEqual(evidenceTrail(board, 2), []);
  board.accounts[0].role = "viewer";
  assert.equal(evidenceTrail(board, 1)[0].status, "Stale");
  assert.match(evidenceTrail(board, 1)[0].reason, /editing access/);
  board.archived = [0];
  assert.deepEqual(evidenceTrail(board, 1), []);
  board.archived = [];
  board.tasks.shift();
  assert.deepEqual(evidenceTrail(board, 1), []);
});

test("Only distinct failed attempts for the same accessible task and check count", () => {
  const accounts = [
    { id: "a", role: "member" },
    { id: "b", role: "viewer" },
  ];
  const failure = (id, extra = {}) => ({
    status: "Failed",
    result: {
      id,
      actor: "a",
      task: 1,
      goal: 2,
      check: 3,
      edition: 1,
      revision: 1,
      outcome: "Failed",
      ...extra,
    },
  });
  const a = failure(1),
    b = failure(2),
    count = (...rows) =>
      repeatedFailures(rows, accounts).map((group) => group.length);
  assert.deepEqual(count(a), []);
  assert.deepEqual(count(b, b, a, a), [2]);
  for (const change of [
    { task: 2 },
    { goal: 3 },
    { check: 4 },
    { edition: 2 },
    { revision: 2 },
    { actor: "b" },
    { actor: "gone" },
    { outcome: "Passed" },
  ])
    assert.deepEqual(count(b, failure(1, change)), []);
  assert.deepEqual(
    count(failure(2, { run: "same" }), failure(1, { run: "same" })),
    [],
  );
  for (const status of ["Passed", "Stale", "Cancelled", "Detached"])
    assert.deepEqual(count({ ...b, status }, a), []);
  accounts[0].role = "viewer";
  assert.deepEqual(count(b, a), []);
});

for (const width of [320, 1440])
  test("Failed check links and recovery at " + width, async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await browserFor(t);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(6000);
    await signup(page, server.url);
    if (width === 320) await page.evaluate(() => action("theme"));
    const { advice, record, act } = await setupCheck(page);
    await record("Failed", "Missing confirmation");
    assert.equal(await advice.count(), 0);
    await record("Failed", "Still missing after refresh");
    assert.match(await advice.innerText(), /failed on 2 attempts/);
    assert.equal(await advice.locator("a").count(), 2);
    await advice.locator("a").last().focus();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.RETRY_DIR) {
      await mkdir(process.env.RETRY_DIR, { recursive: true });
      await advice.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(process.env.RETRY_DIR, width + ".png"),
      });
    }
    await page.keyboard.press("Enter");
    await page.waitForSelector("[data-result]:focus");
    assert.match(
      await page.innerText("[data-result]:focus"),
      /Missing confirmation/,
    );
    await record("Passed", "Received confirmation");
    assert.equal(await advice.count(), 0);
    await act("section:History");
    assert.equal(await page.locator("[data-result]").count(), 3);
  });

test("A cited check result commits one redacted history entry across rejection, retry and restart", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const dir = join(server.dir, "history");
  let db = storage(dir);
  t.after(() => db.close());
  const account = await db.auth("setup", credentials);
  let user = db.session(account.key);
  const actor = user.id;
  const initial = db.read(user);
  const data = {
    ...initial.prefs,
    projects: ["Project"],
    types: ["Content"],
    messages: [],
    templates: [],
    tasks: [
      {
        id: 1,
        p: 0,
        title: "Review",
        owner: -1,
        reviewer: -1,
        s: 0,
        type: 0,
        minutes: 0,
        date: "",
        bin: "",
        checks: [],
        events: [],
      },
    ],
    goalEvents: [],
  };
  const create = event(actor, "create", { title: "Ship" });
  const add = event(actor, "add", {
    goal: create.id,
    method: "Test",
    title: "Run test",
  });
  let state = initial;
  for (const row of [create, add]) {
    data.goalEvents.push(row);
    state = db.write(user, { ...state, name: user.name, data });
    user = db.session(account.key);
  }
  const run = "abcdef01".repeat(8);
  data.goalEvents.push(
    event(actor, "record", {
      goal: create.id,
      check: add.id,
      note: "Private details",
      outcome: "Failed",
      revision: 1,
      edition: 1,
      run,
    }),
  );
  const edit = {
    ...state,
    mutation: crypto.randomUUID(),
    name: user.name,
    data,
  };
  const history = () => db.history({ task: 1 });
  const before = history();
  assert.throws(() => db.write(user, edit), /attempt unavailable/);
  assert.deepEqual(history(), before);
  const save = () =>
    db.write(user, edit, false, false, [], {
      mayCite: (task, id) => task === 1 && id === run,
    });
  const started = Date.now();
  const receipt = save();
  const finished = Date.now();
  assert.deepEqual(save(), receipt);
  db.close();
  db = storage(dir);
  const { rows, revision } = history();
  assert.equal(revision, state.revision + 1);
  assert.equal(rows.length, before.rows.length + 1);
  assert.equal(rows[0].actor, actor);
  assert.equal(rows[0].revision, revision);
  assert.deepEqual(rows[0].delta, {
    goalResult: [null, "#3 · Failed · Session abcdef01ab"],
  });
  const log = db.read(db.session(account.key)).shared.goalEvents;
  assert.equal(log[2].run, run);
  assert.equal(recordedResult(rows[0], log), log[2].id);
  assert.equal(recordedResult(rows[0], []), undefined);
  for (const change of [
    { actor: "other" },
    { task: 2 },
    { outcome: "Passed" },
    { run: "f".repeat(64) },
    { kind: "add" },
  ])
    assert.equal(
      recordedResult(rows[0], log.with(2, { ...log[2], ...change })),
      undefined,
    );
  assert.ok(rows[0].at >= started && rows[0].at <= finished);
  // Both attempts display the same short session label. The event position
  // must still resolve to the exact attempt after a backup and restore.
  const second = run.slice(0, 10) + "f".repeat(54);
  data.goalEvents.push({ ...log[2], id: crypto.randomUUID(), run: second, at: Date.now() });
  const next = { ...edit, ...receipt, mutation: crypto.randomUUID() };
  user = db.session(account.key);
  db.write(user, next, false, false, [], {
    mayCite: (task, id) => task === 1 && id === second,
  });
  const file = join(server.dir, "attempts.json");
  backupWorkspace(dir, file);
  const restored = join(server.dir, "restored");
  restoreWorkspace(file, restored);
  const { DatabaseSync } = await import("node:sqlite");
  const copy = new DatabaseSync(join(restored, "veritas.sqlite"), { readOnly: true });
  try {
    const { unpack } = await import("../journal.js");
    const entries = copy.prepare("SELECT * FROM journal ORDER BY seq DESC LIMIT 2").all().map(unpack);
    const events = JSON.parse(copy.prepare("SELECT data FROM board").get().data).goalEvents;
    assert.deepEqual(entries[1], rows[0]);
    assert.deepEqual(entries.map(r => r.revision), [revision + 1, revision]);
    assert.deepEqual(entries.map(r => events.find(e => e.id === recordedResult(r, events))?.run), [second, run]);
    assert.ok(!JSON.stringify(entries).includes("Private details"));
  } finally {
    copy.close();
  }
  const { reviewEvidence } = await import("../public/review.js");
  const change = editTask => {
    const actor = db.session(account.key);
    const snapshot = db.read(actor);
    const data = { ...snapshot.shared, ...snapshot.prefs };
    editTask(data.tasks[0]);
    return db.write(actor, { ...snapshot, name: actor.name, data });
  };
  change(task => { task.s = 2; task.reviewer = 0; });
  const decide = count => change(task => {
    const entry = [0, "Changes requested", "today", "decision", reviewEvidence(task)];
    if (count != null)
      entry.push({ at: Date.now(), alternatives: "", goalCount: count, product: 0 });
    task.events.push(entry);
    task.decision = entry[1];
    task.s = 1;
  });
  const current = history().revision;
  assert.throws(() => decide(), /latest check results/);
  assert.throws(() => decide(3), /latest check results/);
  assert.equal(history().revision, current);
  decide(4);
  const saved = db.read(db.session(account.key)).shared;
  const info = saved.tasks[0].events.at(-1)[5];
  assert.equal(saved.goalEvents[info.goalCount - 1].run, second);
});

async function setupCheck(page) {
  const press = async (selector) => {
    await page.locator(selector).first().press("Enter");
    await synced(page);
  };
  const act = (a) => press('[data-a^="' + a + '"]:visible');
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Check registration");
  await press(".screen .primary");
  await act("taskSections");
  await act("section:Goals");
  for (const [kind, title] of [
    ["create", "Visitors can register"],
    ["add", "Submit the form"],
  ]) {
    await act("goal:" + kind);
    await page.fill(":is(.screen,.task-editor) [name=title]", title);
    await press(":is(.screen,.task-editor) .primary");
  }
  const advice = page.locator(".retry-advice");
  const record = async (outcome, note) => {
    await act("section:Plan");
    await act("goal:record");
    await page.selectOption(".screen [name=outcome]", outcome);
    await page.fill(".screen [name=note]", note);
    await press(".screen .primary");
    await act("section:Results");
  };
  return { advice, record, act };
}

test("Repeated failures cannot launch helpers or change policy when retry access is revoked", async (t) => {
  const { createServer } = await import("node:http");
  let calls = 0;
  const provider = createServer((req, res) => {
    calls++;
    res.writeHead(503).end();
  });
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => provider.close());
  const endpoint = "http://127.0.0.1:" + provider.address().port;
  const server = await start({ VERITAS_NATIVE_LOOPBACK_CHAT: "1", VERITAS_MODEL_URL: endpoint, VERITAS_HARNESS_URL: endpoint });
  t.after(() => server.close());
  const accounts = await boardAccounts(t, server);
  const owner = await accounts.auth("setup", credentials);
  const { code } = await accounts.admin(owner, "invite", { label: "Editor" });
  const editor = await accounts.auth("join", { ...credentials, username: "editor", code });
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(server.url);
  await submitLogin(page, "editor");
  const { advice, record, act } = await setupCheck(page);
  await act("section:Plan");
  await act("output");
  await page.fill(".screen [name=text]", "Private registration result");
  await page.locator(".screen .primary").press("Enter");
  await synced(page);
  const baseline = (await accounts.read(owner)).shared;
  await record("Failed", "Missing confirmation");
  assert.equal(await advice.count(), 0);
  await record("Failed", "Still missing after refresh");
  assert.match(await advice.innerText(), /failed on 2 attempts/);
  assert.equal(await advice.locator("a").count(), 2);
  const attemptURL = await advice.locator("a").first().evaluate(el => el.href);
  assert.equal(await page.locator(".verification [data-result] details").count(), 2);
  const before = (await accounts.read(owner)).shared;
  assert.deepEqual(before.tasks, baseline.tasks);
  assert.deepEqual(before.helperProfiles, baseline.helperProfiles);
  assert.equal(before.goalEvents.length, baseline.goalEvents.length + 2);
  await act("section:Plan");
  await act("goal:record");
  await page.selectOption(".screen [name=outcome]", "Passed");
  await page.fill(".screen [name=note]", "Stale retry");
  await page.route("**/api/save", async route => {
    await accounts.admin(owner, "remove", { id: editor.actor });
    await route.continue();
  });
  const response = page.waitForResponse("**/api/save");
  await page.locator(".screen .primary").press("Enter");
  assert.equal((await response).status(), 401);
  await page.waitForSelector(".gate [name=username]");
  await page.goto(attemptURL);
  await page.waitForSelector(".gate [name=username]");
  assert.equal(await page.locator("[data-result]").count(), 0);
  assert.doesNotMatch(await page.textContent("body"), /Private registration result|Missing confirmation/);
  assert.deepEqual((await accounts.read(owner)).shared, before);
  assert.equal(calls, 0);
});
