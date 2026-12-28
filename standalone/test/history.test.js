import { webkit } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import { backupWorkspace, restoreWorkspace, storage } from "../store.js";
import { credentials, launch, signup, start, synced } from "./support.js";

test("History and change cursors share committed writes through retries, rollback, migration and recovery", async (t) => {
  const server = await start();
  t.after(() => server.close());
  let cookie = "",
    actor = "";
  async function call(path, data, status = 200, extra = {}) {
    const res = await fetch(server.url + "/api/" + path, {
      method: data ? "POST" : "GET",
      headers: {
        cookie,
        origin: server.url,
        "x-veritas-user": actor,
        "content-type": "application/json",
        ...extra,
      },
      body: data && JSON.stringify(data),
    });
    assert.equal(res.status, status, path);
    if (res.headers.has("set-cookie"))
      cookie = res.headers.get("set-cookie").split(";")[0];
    const body = status === 304 ? {} : await res.json();
    if (body.actor) actor = body.actor;
    return body;
  }
  await call("setup", credentials);
  const s = await call("state");
  const task = {
    id: 1,
    p: 0,
    title: "Earlier title",
    desc: "token = test-secret",
    owner: -1,
    reviewer: -1,
    s: 0,
    type: 0,
    minutes: 0,
    date: "",
    bin: "",
    checks: [],
    events: [],
  };
  const data = {
    ...s.prefs,
    projects: ["Project"],
    types: ["Content"],
    messages: [],
    templates: [],
    tasks: [task],
  };
  let state = await call("save", { ...s, name: credentials.name, data });
  task.title = "Fixed title";
  task.desc = "/Users/test/private";
  const edit = {
    ...state,
    mutation: crypto.randomUUID(),
    name: credentials.name,
    data,
  };
  const [a, b] = await Promise.all([call("save", edit), call("save", edit)]);
  assert.deepEqual(a, b);
  assert.equal(a.revision, state.revision + 1);
  await call("save", { ...edit, name: "Changed name" }, 409);
  await call("save", { ...edit, mutation: crypto.randomUUID() }, 409);
  await server.restart();
  assert.deepEqual(await call("save", edit), a);
  const history = await call("history", { task: 1 });
  assert.equal(history.rows.length, 2);
  const row = history.rows[0];
  assert.equal(row.actor, actor);
  assert.deepEqual(row.delta.title, ["Earlier title", "Fixed title"]);
  assert.deepEqual(row.delta.desc, [null, null]);
  assert(!JSON.stringify(history).includes("test-secret"));
  const empty = await call("changes?since=" + (row.at + 60000));
  assert.deepEqual(empty.events, []);
  assert.deepEqual((await call("changes?cursor=" + empty.cursor)).events, []);
  const first = await call("changes?limit=1");
  assert.deepEqual(Object.keys(first).sort(), ["cursor", "events", "more", "workspace"]);
  assert(first.more);
  const cursor = first.cursor;
  const last = await call("changes?cursor=" + cursor);
  assert.equal(last.events.length, 1);
  assert.equal(last.events[0].revision, a.revision);
  assert.deepEqual(last.events[0].fields, ["title", "desc"]);
  assert(!JSON.stringify(last).includes("Fixed title"));
  assert.deepEqual(
    (await call("changes?since=" + new Date(row.at).toISOString())).events.at(
      -1,
    ),
    last.events[0],
  );
  const res = await fetch(server.url + "/api/changes", { headers: { cookie } });
  await call("changes", null, 304, {
    "if-none-match": res.headers.get("etag"),
  });
  await call("changes?cursor=unknown", null, 410);
  await call("changes?cursor=latest", null, 410);
  await call("changes?cursor=" + cursor + "&since=1", null, 400);
  await call("changes?limit=1&limit=2", null, 400);
  await call("changes?limit=201", null, 400);
  await call("changes?limit=0", null, 400);
  await call("changes", null, 404, {
    "x-veritas-workspace": crypto.randomUUID(),
  });
  const restore = {
    ...a,
    mutation: crypto.randomUUID(),
    seq: row.seq,
    field: "title",
    task: 1,
  };
  await call("restore-field", { ...restore, field: "desc" }, 400);
  await call("restore-field", { ...restore, field: "s" }, 400);
  const sql = new DatabaseSync(join(server.dir, "veritas.sqlite"));
  sql.exec(
    "CREATE TRIGGER fail_write BEFORE UPDATE ON board BEGIN SELECT RAISE(ABORT,'stop'); END;",
  );
  await call("restore-field", restore, 500);
  assert.deepEqual(await call("history", { task: 1 }), history);
  sql.exec("DROP TRIGGER fail_write");
  sql.close();
  const done = await call("restore-field", restore);
  assert.deepEqual(await call("restore-field", restore), done);
  const changed = await call("history", { task: 1 });
  const resumed = await call("changes?cursor=" + empty.cursor);
  assert.deepEqual(
    resumed.events.map((r) => r.revision),
    [done.revision],
  );
  assert.deepEqual(changed.rows[0].delta, {
    title: ["Fixed title", "Earlier title"],
  });
  const file = join(server.dir, "archive.json"),
    dest = join(server.dir, "restored");
  backupWorkspace(server.dir, file);
  assert(
    !JSON.stringify(JSON.parse(await readFile(file)).payload.history).includes(
      "/Users/test/",
    ),
  );
  restoreWorkspace(file, dest);
  const recovered = storage(dest);
  try {
    assert.deepEqual(recovered.history({ task: 1 }), changed);
    assert.throws(() => recovered.feed(new URLSearchParams({ cursor })), {
      status: 410,
    });
  } finally {
    recovered.close();
  }
  const prior = cookie;
  await call("logout", {});
  cookie = prior;
  await call("changes?cursor=" + cursor, null, 401);
  await call("history", { task: 1 }, 401);
});

async function create(page, title) {
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", title);
  await page.click(".screen .primary");
  await synced(page);
}
async function edit(page, title) {
  await page.click("article h1");
  await page.fill("[name=title]", title);
  await page.click("#actions .primary");
  await synced(page);
}
async function shot(page, label) {
  const dir = process.env.HISTORY_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({
    path: join(dir, label + ".png"),
    animations: "disabled",
  });
}
for (const personal of [false, true])
  test(
    "Compare, cancel, restore and retain later assignment on " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(5000);
      if (personal) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      const dispatches = [];
      page.on("request", request => {
        if (/\/api\/(agent(\/launch)?|run)$/.test(request.url())) dispatches.push(request.url());
      });
      await create(page, "Confirm opening hours");
      for (const action of ["review", "approve"]) {
        await page.click('[data-a="' + action + '"]');
        await synced(page);
      }
      await page.fill(".screen textarea", "Checked the earlier schedule.");
      await page.click(".screen .primary");
      await synced(page);
      await page.click("[data-a=reopen]");
      await synced(page);
      await edit(page, "Confirm weekend hours");
      await page.selectOption("[data-change=owner]", "0");
      await synced(page);
      if (personal) {
        await page.click("[data-a=theme]");
        await synced(page);
        await page.setViewportSize({ width: 320, height: 780 });
      }
      const open = async () => {
        await page.focus(".activity-history");
        await page.keyboard.press("Enter");
        await page.click('dialog button:text("Compare title")');
        await page.waitForSelector("dialog .primary");
      };
      await open();
      assert.match(await page.innerText("dialog"), /Confirm opening hours/);
      assert(
        await page.evaluate(
          () =>
            document.querySelector("dialog").scrollWidth <=
            document.querySelector("dialog").clientWidth,
        ),
      );
      await shot(page, personal ? "personal-narrow-dark" : "shared-wide-light");
      await page.keyboard.press("Escape");
      assert.equal(await page.innerText("article h1"), "Confirm weekend hours");
      await page.reload();
      await page.waitForSelector(".activity-history");
      const snapshot = await page.evaluate(() => task());
      assert.equal(snapshot.events.filter(e => e[3] === "decision").length, 1);
      assert.notEqual(snapshot.decision, "Approved");
      const previous = await page.evaluate(() => api("history", { task: task().id }));
      await open();
      await page.click("dialog .primary");
      await page.waitForSelector("dialog", { state: "detached" });
      assert.equal(await page.innerText("article h1"), "Confirm opening hours");
      await page.reload();
      await page.waitForSelector("header");
      assert.equal(await page.evaluate(() => db.tasks[0].owner), 0);
      const restored = await page.evaluate(() => db.tasks[0]);
      const history = await page.evaluate(() => api("history", { task: db.tasks[0].id }));
      assert.equal(history.rows.length, previous.rows.length + 1);
      assert.deepEqual(history.rows[0].delta, { title: ["Confirm weekend hours", "Confirm opening hours"] });
      assert.deepEqual(restored, { ...snapshot, title: "Confirm opening hours" });
      assert.deepEqual(dispatches, []);
      assert.equal(
        await page.evaluate(() => db.tasks[0].title),
        "Confirm opening hours",
      );
      assert.deepEqual(errors, []);
    },
  );

test("Two tabs compare repeated conflicts and refuse a stale restore", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const a = await (await browser.newContext()).newPage();
  await signup(a, server.url);
  await create(a, "Start here");
  const b = await a.context().newPage();
  b.setDefaultTimeout(5000);
  await b.goto(server.url);
  await b.click('[data-a="open:1"]');
  await b.click("article h1");
  await b.fill("[name=title]", "My draft");
  await edit(a, "First intervening change");
  await b.click("#actions .primary");
  await b.waitForSelector("dialog .field-value");
  assert.match(await b.innerText("dialog"), /First intervening change/);
  await a.selectOption("[data-change=owner]", "0");
  await synced(a);
  await edit(a, "Second intervening change");
  assert.equal(await b.isDisabled("dialog .primary"), true);
  await b.getByLabel("Use my title").check();
  await b.click("dialog .primary");
  await b.waitForSelector('dialog :text("Second intervening change")');
  assert.match(await b.innerText("dialog"), /My draft/);
  assert.equal(await b.isDisabled("dialog .primary"), true);
  await b.getByLabel("Use my title").check();
  await b.click("dialog .primary");
  await synced(b);
  assert.equal(await b.evaluate(() => task().owner), 0);
  assert.equal(await b.innerText("article h1"), "My draft");
  await a.waitForSelector('article h1:text("My draft")');
  await b.fill("[data-form=comment] input", "Keep this unsent note.");
  await b.click(".activity-history");
  await b.locator('dialog button:text("Compare title")').first().click();
  await b.waitForSelector("dialog .primary");
  await edit(a, "Edit after preview");
  await b.click("dialog .primary");
  await b.waitForSelector('dialog button:text("Compare again")');
  assert.match(await b.innerText("dialog"), /Second intervening change/);
  await b.click("dialog .primary");
  await b.waitForSelector('dialog :text("Edit after preview")');
  await b.click('dialog button:text("Cancel")');
  await b.waitForSelector('article h1:text("Edit after preview")');
  assert.equal(await b.inputValue("[data-form=comment] input"), "Keep this unsent note.");
  assert.equal(await a.inputValue("[data-form=comment] input"), "");
});

test("A lost save response can be retried without recording another edit", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await signup(page, server.url);
  await create(page, "Before retry");
  let intercepted = false;
  await page.route("**/api/save", async (route) => {
    if (intercepted) return route.continue();
    intercepted = true;
    const accepted = await route.fetch();
    assert.equal(accepted.status(), 200);
    await route.abort("failed");
  });
  await page.click("article h1");
  await page.fill("[name=title]", "After retry");
  await page.click("#actions .primary");
  await page.click('dialog button:text("Retry")');
  await synced(page);
  await page.reload();
  await page.waitForSelector("header");
  assert.equal(await page.evaluate(() => db.tasks[0].title), "After retry");
  assert.equal(
    await page.evaluate(
      async () => (await api("history", { task: 1 })).rows.length,
    ),
    2,
  );
});

test("Version two migrates with no invented earlier edits", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const dir = join(server.dir, "migration");
  let db = storage(dir);
  const owner = await db.auth("setup", credentials),
    user = db.session(owner.key);
  const state = db.read(user);
  const task = {
    id: 1,
    p: 0,
    title: "Existing work",
    owner: -1,
    reviewer: -1,
    s: 0,
    type: 0,
    minutes: 0,
    date: "",
    bin: "",
    checks: [],
    events: [],
  };
  const data = {
    ...state.prefs,
    projects: ["Project"],
    types: ["Content"],
    messages: [],
    templates: [],
    tasks: [task],
  };
  db.write(user, { ...state, data, name: user.name });
  db.close();
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  sql.exec(
    "ALTER TABLE invites DROP COLUMN accepted; ALTER TABLE invites DROP COLUMN role; ALTER TABLE invites DROP COLUMN recipient; ALTER TABLE invites DROP COLUMN username; ALTER TABLE sessions DROP COLUMN client; DROP TRIGGER invalidate_agent_tokens; DROP TABLE agent_tokens; DROP TABLE room_reads; DROP TABLE room_messages; DROP TABLE journal; DROP TABLE stream; DROP TABLE mutations; PRAGMA user_version=2",
  );
  sql.close();
  db = storage(dir);
  try {
    assert.deepEqual(db.history({ task: 1 }).rows, []);
    const actor = db.session(owner.key),
      current = db.read(actor);
    assert.equal(current.shared.tasks[0].title, "Existing work");
    data.tasks[0].title = "First tracked edit";
    db.write(actor, { ...current, data, name: user.name });
    assert.deepEqual(db.history({ task: 1 }).rows[0].delta, {
      title: ["Existing work", "First tracked edit"],
    });
  } finally {
    db.close();
  }
});

test("Role changes and removal apply to history, restore and cursor reads", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const db = storage(server.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const u = db.session(owner.key);
  const { code } = db.admin(u, "invite", { label: "Editor" });
  const editor = await db.auth("join", {
    ...credentials,
    username: "editor",
    code,
  });
  const headers = {
    origin: server.url,
    cookie: "vk7=" + editor.key,
    "x-veritas-user": editor.actor,
    "content-type": "application/json",
  };
  const call = (path, body) =>
    fetch(server.url + "/api/" + path, {
      headers,
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
    });
  const data = {
    ...db.read(u).prefs,
    projects: ["Alpha"],
    types: ["Content"],
    templates: [],
    messages: [],
    tasks: [
      {
        id: 1,
        title: "First title",
        s: 0,
        p: 0,
        owner: 0,
        reviewer: -1,
        type: 0,
        minutes: 0,
        bin: "",
        date: "",
        checks: [],
        events: [],
      },
    ],
  };
  const write = () => {
    const user = db.session(owner.key);
    return db.write(user, { ...db.read(user), data, name: user.name });
  };
  write();
  data.tasks[0].title = "Subsequent title";
  write();
  const row = (await (await call("history", { task: 1 })).json()).rows[0];
  const { cursor } = await (await call("changes")).json();
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(server.url);
  await page.fill("[name=username]", "editor");
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  await page.goto(server.url + "/#task/1");
  await page.fill("[data-form=comment] input", "Private note before a demotion");
  await page.click(".activity-history");
  await page.locator('dialog button:text("Compare title")').first().click();
  await page.waitForSelector("dialog .primary");
  await page.route("**/api/restore-field", async route => {
    db.admin(u, "role", { id: editor.actor, role: "viewer" });
    await route.continue();
  });
  const response = page.waitForResponse(res => res.url().endsWith("/api/restore-field"));
  await page.click("dialog .primary");
  assert.equal((await response).status(), 409);
  // The next refresh closes the obsolete comparison without ending this session.
  await page.evaluate(() => refresh());
  await page.waitForSelector("dialog", { state: "detached" });
  await page.waitForFunction(() => db.accounts[me].role === "viewer");
  assert.ok(await page.isDisabled("[data-form=comment] input"));
  assert.equal(await page.inputValue("[data-form=comment] input"), "Private note before a demotion");
  assert.equal(db.read(u).shared.tasks[0].title, "Subsequent title");
  assert.ok(!JSON.stringify(db.read(u).shared).includes("Private note before a demotion"));
  const current = db.read(db.session(editor.key));
  const mutation = {
    seq: row.seq,
    field: "title",
    task: 1,
    revision: current.revision,
    version: current.version,
    mutation: crypto.randomUUID(),
  };
  assert.equal((await call("restore-field", mutation)).status, 403);
  assert.equal((await call("history", { task: 1 })).status, 200);
  db.admin(u, "remove", { id: editor.actor });
  assert.equal((await call("changes?cursor=" + cursor)).status, 401);
  assert.equal((await call("history", { task: 1 })).status, 401);
  assert.equal((await call("restore-field", mutation)).status, 401);
  assert.equal(db.read(u).shared.tasks[0].title, "Subsequent title");
});

for (const engine of process.env.TEST_WEBKIT
  ? ["chrome", "webkit"]
  : ["chrome"])
  test(
    "Personal restore preserves imported preferences and receipts across intervening writes and reload in " +
      engine,
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser =
        engine === "chrome"
          ? await launch()
          : await webkit.launch({ executablePath: process.env.TEST_WEBKIT });
      t.after(() => browser.close());
      const page = await browser.newPage();
      await page.goto(server.url + "/?personal");
      await page.waitForSelector("header");
      await synced(page);
      await create(page, "Initial title");
      await edit(page, "Later title");
      const { restore, receipt, taskId, save, saved } = await page.evaluate(
        async () => {
          const { snapshot } = await import("./transfer.js");
          const taskId = task().id;
          const { rows } = await api("history", { task: taskId });
          const account = session.accounts[0];
          const settings = await api("transfer-settings", {
            revision: session.revision,
            actor: account.id,
            role: account.role,
            confirmed: true,
            operation: "import",
            file: snapshot({ highlight: 5 }),
          });
          const restore = {
            revision: settings.revision,
            version: 0,
            task: taskId,
            field: "title",
            seq: rows[0].seq,
            mutation: crypto.randomUUID(),
          };
          const receipt = await api("restore-field", restore);
          const state = await api("state");
          const data = workspace(state);
          if (data.highlight !== 5)
            throw Error("Restore discarded imported preferences");
          data.tasks.find((x) => x.id === taskId).title = "Subsequent title";
          const save = {
            revision: receipt.revision,
            version: 0,
            mutation: crypto.randomUUID(),
            name: account.name,
            data,
          };
          const [saved, repeated] = await Promise.all([
            api("save", save),
            api("save", save),
          ]);
          if (saved.revision !== repeated.revision)
            throw Error("Duplicate write");
          return { restore, receipt, taskId, save, saved };
        },
      );
      await page.reload();
      await page.waitForSelector("header");
      const outcome = await page.evaluate(
        async ({ restore, taskId, save }) => {
          const replay = async (path, body) =>
            api(path, body).catch((e) => e.status);
          const repeated = await replay("restore-field", restore);
          const mismatch = await replay("save", { ...save, name: "Different" });
          const wrongPath = await replay("restore-field", {
            ...restore,
            mutation: save.mutation,
          });
          const state = await api("state");
          const { rows } = await api("history", { task: taskId });
          return {
            repeated,
            mismatch,
            wrongPath,
            revision: state.revision,
            title: state.shared.tasks.find((t) => t.id === taskId).title,
            highlight: workspace(state).highlight,
            restores: rows.filter(
              (r) => r.delta.title?.[1] === "Initial title" && !r.created,
            ).length,
          };
        },
        { restore, taskId, save },
      );
      assert.deepEqual(outcome, {
        repeated: receipt,
        mismatch: 409,
        wrongPath: 409,
        revision: saved.revision,
        title: "Subsequent title",
        highlight: 5,
        restores: 1,
      });
    },
  );

test("Review competing fields independently and preserve the other writer's title", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const a = await (await browser.newContext()).newPage();
  await signup(a, server.url);
  await create(a, "Before");
  const b = await a.context().newPage();
  b.setDefaultTimeout(6000);
  await b.goto(server.url);
  await b.click('[data-a="open:1"]');
  await b.click("[data-a=more]");
  await b.click('[data-a="edit:both"]');
  await b.fill("[name=title]", "Local title");
  await b.fill("[data-form=edit] textarea", "Local description");
  await edit(a, "Shared title");
  await b.click("[data-form=edit] .primary");
  assert.equal(await b.getByLabel("Use my title").isChecked(), false);
  assert.equal(await b.getByLabel("Use my description").isChecked(), true);
  await b.click("dialog .primary");
  await synced(b);
  await a.waitForFunction(() => task().desc === "Local description");
  assert.equal(await a.evaluate(() => task().title), "Shared title");
  assert.equal(await b.evaluate(() => draftShelf.records().length), 0);

  await b.click("article h1");
  await b.fill("[name=title]", "Edit during archive");
  await a.click('[data-a="more"]');
  await a.click('[data-a="archive"]');
  await synced(a);
  await b.click("#actions .primary");
  await b.waitForSelector('dialog :text("no longer active")');
  assert.equal(await b.locator("dialog .primary").count(), 0);
  assert.equal(await b.evaluate(() => draftShelf.records().length), 1);
});

test("Every journal field produces an ordered value-free change event", async (t) => {
  const { record, unpack } = await import("../journal.js");
  const { fields } = await import("../public/history.js");
  const server = await start();
  t.after(() => server.close());
  const session = await fetch(server.url + "/api/setup", {
    method: "POST",
    headers: { origin: server.url, "content-type": "application/json" },
    body: JSON.stringify(credentials),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie").split(";")[0];
  const { actor } = await session.json();
  const read = async (query = "") => {
    const response = await fetch(server.url + "/api/changes" + query, { headers: { cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const baseline = await read();
  const sql = new DatabaseSync(join(server.dir, "veritas.sqlite"));
  t.after(() => sql.close());
  const expected = [];
  const names = Object.keys(fields);
  const privateValues = ["/Users/qa/private", "C:\\Users\\qa\\private", "claim_key = fixture", "token = fixture"];
  // Isolate the journal encoder from form validation, including fields normally
  // constrained to numbers, arrays or enums. No user-provided data is used.
  let board = { tasks: [{ id: 1 }], goalEvents: [] };
  const at = Date.now();
  sql.exec("BEGIN IMMEDIATE");
  for (const value of privateValues) {
    for (const field of names) {
      const next = structuredClone(board);
      if (field === "agentStatus")
        (next.tasks[0].agentNotices ??= []).push({status:"failed",ref:value});
      else if (field === "briefSubmission")
        (next.tasks[0].briefs ??= []).push({kind:"submit",edition:1,reason:value});
      else if (field === "galleryEntry")
        (next.gallery ??= []).push({actor, task: 1, project: next.tasks[0].p, audience: value});
      else if (field === "newlyBlocked") {
        // Each fixture begins with a clear blocker. The reason stays private.
        delete board.tasks[0].block;
        next.tasks[0].block = value + " start";
      }
      else if (field === "goalResult")
        next.goalEvents.push({ kind: "record", task: 1, actor, outcome: "Passed", note: value });
      else if (field === "delivery") {
        const id = String(expected.length);
        (next.deliveries ??= []).push({ kind: "preview", id, delivery: id, actor, items: [{ id: 1 }], summary: value });
      } else next.tasks[0][field] = value;
      const seq = expected.length + 1;
      record(sql, board, next, { id: actor }, seq, at);
      expected.push({ seq, revision: seq, task: 1, actor, at, kind: "updated", fields: field === "newlyBlocked" ? ["block",field] : [field] });
      board = next;
    }
  }
  sql.prepare("UPDATE board SET revision=?").run(expected.length);
  assert.deepEqual(await read(), baseline);
  sql.exec("COMMIT");
  const rows = sql.prepare("SELECT * FROM journal ORDER BY seq").all().map(unpack);
  assert.equal(rows.length, expected.length);
  for (const row of rows) {
    for (const [field, pair] of Object.entries(row.delta)) {
      if (field === "goalResult") assert.match(pair[1], /^#\d+ · Passed$/);
      else if (field === "agentStatus") assert.deepEqual(pair,[null,"failed"]);
      else if (field === "galleryEntry") assert.deepEqual(pair,[null, Math.ceil(row.seq / names.length)]);
      else if (field === "newlyBlocked" || field === "briefSubmission") assert.deepEqual(pair,[null,1]);
      else if (field === "delivery") assert.deepEqual(pair, [null, "preview"]);
      else assert.deepEqual(pair, [field === "priority" && row.seq <= names.length ? 2 : null, null]);
    }
  }
  const page = await read("?limit=200&cursor=" + baseline.cursor);
  assert.deepEqual(page, {
    workspace: baseline.workspace,
    events: expected,
    more: false,
    cursor: baseline.cursor.replace(/\.0$/, "." + rows.length),
  });
  const file = join(server.dir, "history-export.json");
  backupWorkspace(server.dir, file);
  const archive = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(archive.payload.history, rows);
  for (const value of privateValues)
    assert.equal(JSON.stringify(archive.payload.history).includes(JSON.stringify(value).slice(1, -1)), false);
  const destination = join(server.dir, "history-restored");
  restoreWorkspace(file, destination);
  const restored = new DatabaseSync(join(destination, "veritas.sqlite"), { readOnly: true });
  try {
    assert.deepEqual(restored.prepare("SELECT * FROM journal ORDER BY seq").all().map(unpack), rows);
  } finally {
    restored.close();
  }
});
