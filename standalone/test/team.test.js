import { browserFor } from "./browser-fixture.js";
import { backupWorkspace, restoreWorkspace } from "../store.js";
import { DatabaseSync } from "node:sqlite";
import { join as pathJoin } from "node:path";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { submitLogin, start, signup, synced, credentials } from "./support.js";
import { createServer } from "node:http";
import { once } from "node:events";
function client(server) {
  let cookie = "",
    actor = "";
  return async (action, data, status = 200, origin = server.url) => {
    const response = await fetch(server.url + "/api/" + action, {
      method: data ? "POST" : "GET",
      headers: {
        origin,
        cookie,
        "x-veritas-user": actor,
        "content-type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await response.json();
    if (result.actor) actor = result.actor;
    if (Array.isArray(status)) {
      assert.ok(status.includes(response.status), action + " " + response.status);
      return response.status;
    }
    assert.equal(response.status, status, action + " " + (result.error ?? ""));
    if (response.headers.get("set-cookie"))
      cookie = response.headers.get("set-cookie").split(";")[0];
    return result;
  };
}
test("Identity, invitation, member isolation, conflict handling and recovery", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const owner = client(server),
    member = client(server),
    other = client(server),
    anonymous = client(server);
  await anonymous("save", {}, 401);
  await anonymous("setup", credentials, 403, "https://example.com");
  const { recovery } = await owner("setup", credentials);
  await other("setup", credentials, 409);
  await other("login", credentials);
  const { code } = await owner("invite", { label: "Teammate" });
  const join = { ...credentials, username: "teammate", code };
  await member("join", join);
  await anonymous("join", { ...join, username: "bad" }, 403);
  await member("invite", { label: "test" }, 403);
  await member("tailscale", {}, 403);
  const a = await owner("state"),
    b = await member("state");
  assert.notEqual(a.slot, b.slot);
  assert.notEqual(a.accounts[0].id, a.accounts[1].id);
  assert.equal(a.accounts[0].password, undefined);
  const data = {
    ...a.prefs,
    projects: ["Project"],
    types: ["Writing"],
    tasks: [],
    messages: [],
    templates: [],
    chats: [
      { id: crypto.randomUUID(), title: "Private", project: 0, messages: [] },
    ],
  };
  await owner("save", { ...a, data, name: "New name" });
  await member("save", { ...b, data, name: "Sam Lee" }, 409);
  const latest = await member("state");
  assert.equal(latest.accounts[0].id, a.accounts[0].id);
  assert.equal(latest.prefs.chats, undefined);
  assert.equal(latest.shared.projects[0], "Project");
  const memberId = b.accounts[1].id;
  await owner("role", { id: memberId, role: "viewer" });
  const snapshot = await member("state");
  await member(
    "save",
    {
      ...snapshot,
      name: "Eli",
      data: { ...snapshot.shared, ...snapshot.prefs, projects: ["Changed"] },
    },
    403,
  );
  await member("save", {
    ...snapshot,
    name: "Eli",
    data: { ...snapshot.shared, ...snapshot.prefs, dark: true },
  });
  await owner("role", { id: memberId, role: "admin" });
  await member("invite", { label: "Third" });
  await member("role", { id: memberId, role: "owner" }, 403);
  const reset = await anonymous("recover", {
    ...credentials,
    code: recovery,
    password: "replacement test passphrase",
  });
  assert.notEqual(reset.recovery, recovery);
  assert.equal((await owner("state")).login, true);
  assert.equal((await other("state")).login, true);
  await owner("recover", { ...credentials, code: recovery }, 403);
  await owner("login", credentials, 403);
  const replace = await anonymous("resetMember", { id: b.accounts[1].id });
  assert.equal((await member("state")).login, true);
  await member("login", join, 403);
  await member("recover", { ...join, code: replace.code });
  assert.equal((await member("state")).slot, 1);
  await member("logout", {});
  assert.equal((await member("state")).login, true);
});
test("Two browser sessions share assignments, discussions and individual preferences", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const a = await browser.newPage(),
    b = await browser.newPage();
  b.setDefaultTimeout(5000);
  async function checkRestrictedLibrary() {
    const disabled = ['New template', 'New SOP', 'Add action', 'New skill', 'New reference', 'New workflow'];
    const tabs = ['Tasks', 'SOPs', 'Actions', 'Skills', 'References', 'Workflows'];
    await b.evaluate(() => go("library", 0));
    for (const [index, tab] of tabs.entries()) {
      await b.getByRole("button", { name: tab, exact: true }).click();
      assert.equal(await b.getByRole("button", { name: disabled[index], exact: true }).count(), 0);
    }
    await b.getByRole("button", { name: "Open workflow", exact: true }).click();
    await b.getByLabel("Workflow name").waitFor();
    assert.equal(await b.getByLabel("Workflow name").inputValue(), "Review launch");
    assert.equal(await b.locator("[data-store], [data-schedules]").count(), 0);
    await b.evaluate(() => { action("close"); openTask(1); });
  }

  await signup(a, server.url);
  await a.evaluate(() => go("settings", 2));
  await a.click("[data-a=invite]");
  await a.fill("[name=title]", "Eli Park");
  await a.click(".screen .primary");
  const code = await a.innerText(".screen code");
  await b.goto(server.url);
  await b.click("[data-mode=join]");
  for (const [k, v] of Object.entries({
    code,
    name: "Eli Park",
    username: "elipark",
    password: credentials.password,
    confirm: credentials.password,
  }))
    await b.fill("[name=" + k + "]", v);
  await b.click(".primary");
  await b.click("text=I saved my key");
  await b.waitForSelector("header");
  await synced(b);
  await a.reload();
  await a.waitForSelector("header");
  await a.click("header [data-a=new]");
  await a.fill("[name=title]", "Review the launch");
  await a.selectOption("[name=assignee]", "1");
  await a.selectOption("[name=reviewBy]", "1");
  await a.click(".screen .primary");
  await a.evaluate(() => {
    db.workflows = [{
      id: crypto.randomUUID(), archived: false, editions: [{
        edition: 1, name: "Review launch", trigger: "manual",
        steps: [{ kind: "result", label: "Title", field: "title" }],
      }],
    }];
    commit();
  });
  await synced(a);
  await b.evaluate(async () => {
    await refresh();
    go("mine");
  });
  assert.match(await b.innerText("main"), /Review the launch/);
  await b.click('[data-a="open:1"]');
  await b.fill("[name=title]", "Ready");
  await b.click("[data-form=comment] button");
  await synced(b);
  await a.evaluate(() => refresh());
  const memberText = await a.innerText("main");
  assert.match(memberText, /Eli Park/);
  assert.match(memberText, /Ready/);
  await b.click("[data-a=theme]");
  await synced(b);
  await a.evaluate(() => refresh());
  assert.notEqual(
    await a.evaluate(() => db.dark),
    await b.evaluate(() => db.dark),
  );
  await a.evaluate(() => go("settings", 2));
  const roleSelect = '[data-change="role:1"]';
  await a.click(".role-guide summary");
  for (const role of ["Owner", "Admin", "Member", "Reviewer", "Read-only"]) assert.ok((await a.innerText(".role-guide")).includes(role));
  await a.selectOption(roleSelect, "3");
  await a.keyboard.press("Escape");
  await a.waitForSelector("dialog", { state: "detached" });
  assert.equal(await a.inputValue(roleSelect), "0");
  await a.setViewportSize({ width: 320, height: 850 });
  await a.evaluate(() => action("theme"));
  await synced(a);
  await a.selectOption(roleSelect, "3");
  assert.match(await a.innerText("dialog"), /@elipark/);
  if (process.env.ROLES_DIR) {
    await mkdir(process.env.ROLES_DIR, { recursive: true });
    await a.screenshot({
      path: pathJoin(process.env.ROLES_DIR, "role-phone.png"),
    });
  }
  assert.ok(
    await a.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        document.querySelector("dialog").scrollWidth <=
          document.querySelector("dialog").clientWidth,
    ),
  );
  await a.focus("dialog .primary");
  await a.keyboard.press("Enter");
  await b.waitForFunction(() => db.accounts[me].role === "reviewer");
  await checkRestrictedLibrary();
  assert.ok(await b.isDisabled("select[name=owner]"));
  await b.fill("[data-form=comment] input", "Reviewing now");
  await b.click("[data-form=comment] button");
  await synced(b);
  await a.waitForFunction(
    () => db.tasks[0].events.at(-1)?.[1] === "Reviewing now",
  );
  await a.evaluate(() => {
    go("project");
    openTask(1);
  });
  await a.click("[data-a=review]");
  await synced(a);
  await b.waitForSelector("[data-a=approve]:enabled");
  await b.click("[data-a=approve]");
  await b.click(".screen .primary");
  await synced(b);
  assert.equal(await b.evaluate(() => task().decision), "Approved");
  await a.setViewportSize({ width: 1440, height: 900 });
  await a.evaluate(async () => {
    await refresh();
    go("settings", 2);
    action("theme");
  });
  await synced(a);
  await a.click(".role-guide summary");
  if (process.env.ROLES_DIR)
    await a.screenshot({
      path: pathJoin(process.env.ROLES_DIR, "roles-wide.png"),
    });
  const stale = await b.evaluate(() => ({
    revision: session.revision,
    version: session.version,
    name: db.people[me],
    data: db,
  }));
  await b.focus("[data-form=comment] input");
  await a.selectOption(roleSelect, "1");
  await a.click("dialog .primary");
  await a.waitForFunction(() => db.accounts[1].role === "viewer");
  await b.waitForFunction(() => db.accounts[me].role === "viewer");
  await checkRestrictedLibrary();
  assert.ok(await b.isDisabled("[data-form=comment] input"));
  assert.equal(
    await b.evaluate(async (body) => {
      try {
        await api("save", body);
      } catch (e) {
        return e.status;
      }
    }, stale),
    409,
  );
  const reviewed = await b.evaluate(() => task().events);
  await b
    .locator("a")
    .filter({ hasText: "View evidence" })
    .first()
    .press("Enter");
  await b.waitForSelector("vk-decisions .decision:focus details[open]");
  assert.equal(await b.evaluate(() => db.accounts[me].role), "viewer");
  assert.deepEqual(await b.evaluate(() => task().events), reviewed);
  assert.equal(await b.locator("[data-a=approve]:enabled").count(), 0);
  await b.evaluate(() => go("project"));
  assert.equal(await b.isDisabled("header [data-a=new]"), true);
  await b.click("[data-a=theme]");
  await synced(b);
  await a.selectOption('[data-change="role:1"]', "0");
  await a.click("dialog .primary");
  await a.waitForFunction(() => db.accounts[1].role === "member");
  await b.waitForSelector("header [data-a=new]:enabled");
  await a.click('[data-a="removeMember:1"]');
  await a.click("dialog .danger");
  await b.waitForSelector(".gate");
  const native = process.env.VERITAS_TEST_NATIVE;
  const sql = new DatabaseSync(pathJoin(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"), {
    readOnly: true,
  });
  try {
    const records = sql
      .prepare(
        native
          ? "SELECT actor,action,target FROM preview_identity_audit WHERE action IN ('role','remove') ORDER BY seq"
          : "SELECT actor,action,target FROM audit WHERE action IN ('role','remove') ORDER BY rowid",
      )
      .all();
    assert.deepEqual(
      records.map((e) => e.action),
      ["role", "role", "role", "remove"],
    );
    assert.ok(
      records.every(
        (e) =>
          e.actor === stale.data.accounts[0].id &&
          e.target === stale.data.accounts[1].id,
      ),
    );
  } finally {
    sql.close();
  }
});
test("Harness uses configured endpoint, preserves context and renders plain text", async (t) => {
  let request;
  const fake = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    request = JSON.parse(text);
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "<b>Review complete</b>" } }],
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  t.after(() => fake.close());
  const server = await start({
    VERITAS_HARNESS_URL:
      "http://127.0.0.1:" + fake.address().port + "/v1/chat/completions",
  });
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  await signup(page, server.url);
  await page.evaluate(() => loadDemo(1));
  await synced(page);
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  await page.fill("[name=text]", "Review this project");
  await page.press("[name=text]", "Enter");
  if (process.env.VERITAS_TEST_NATIVE) {
    await page.locator(".cloud-preview[open] pre").filter({hasText: "Review this project"}).waitFor();
    assert.equal(request, undefined);
    await page.press("[name=text]", "Enter");
  }
  await page.waitForSelector(".turn:nth-child(2)");
  assert.match(request.messages[0].content, /CSV export/);
  assert.match(await page.innerText(".chat-log"), /<b>Review complete/);
  assert.equal(await page.locator(".chat-log b").count(), 0);
  await synced(page);
});
test("Review requires the assigned account and preserves the work it decided on", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const author = client(server),
    reviewer = client(server);
  await author("setup", credentials);
  const { code } = await author("invite", { label: "Reviewer" });
  await reviewer("join", {
    ...credentials,
    username: "eli",
    name: "Eli",
    code,
  });
  const a = await author("state");
  const task = {
    id: 1,
    title: "Approve pricing",
    procedure: { name: "Pricing workflow", version: 1, steps: ["Read"] },
    p: 0,
    type: 0,
    owner: 0,
    reviewer: 1,
    s: 2,
    date: "",
    minutes: 0,
    bin: "",
    checks: [["Read", true]],
    events: [],
    output: "First version",
  };
  const shared = {
    projects: ["Personal"],
    types: ["Content"],
    tasks: [task],
    messages: [],
    templates: [],
  };
  await author("save", { ...a, name: "Sam", data: { ...shared, ...a.prefs } });
  async function update(client, edit, status) {
    const state = await client("state");
    const data = { ...state.shared, ...state.prefs };
    edit(data.tasks[0], state.slot);
    await client(
      "save",
      { ...state, name: state.accounts[state.slot].name, data },
      status,
    );
  }
  const { reviewEvidence } = await import("../public/review.js");
  function approve(t, slot) {
    t.events.push([slot, "Approved", "today", "decision", reviewEvidence(t)]);
    t.s = 3;
    t.decision = "Approved";
  }
  await update(author, approve, 403);
  const stale = await reviewer("state");
  await update(
    author,
    (t) => {
      t.sources = [{ name: "reference.txt", bytes: "SGVsbG8=" }];
      t.requirements = [{ title: "Pricing", version: null }];
    },
    200,
  );
  for (const approved of [true, false]) {
    const data = structuredClone({ ...stale.shared, ...stale.prefs });
    const item = data.tasks[0];
    const decision = approved ? "Approved" : "Changes requested";
    item.events.push([
      stale.slot,
      decision + " · Old copy",
      "today",
      "decision",
      reviewEvidence(item),
    ]);
    item.s = approved ? 3 : 1;
    item.decision = decision;
    await reviewer("save", { ...stale, name: "Eli", data }, 409);
  }
  await update(reviewer, approve, 400);
  await update(
    author,
    (t) => {
      t.requirements[0].version = 2;
    },
    400,
  );
  await update(
    author,
    (t) => {
      t.requirements[0].version = 1;
    },
    200,
  );
  await update(
    reviewer,
    (t, i) => {
      approve(t, i);
      t.requirements[0].title = "Different deliverable";
    },
    409,
  );
  await update(
    author,
    (t) => {
      t.s = 3;
    },
    400,
  );
  await update(
    reviewer,
    (t, i) => {
      approve(t, i);
      t.output = "Different";
    },
    409,
  );
  const id = a.accounts[1].id;
  await author("role", { id, role: "reviewer", previous: "member" });
  await author("role", { id, role: "admin", previous: "member" }, 409);
  await author("remove", { id, previous: "admin" }, 409);
  await author("remove", { id: a.accounts[0].id }, 400);
  await author("role", { id: a.accounts[0].id, role: "viewer" }, 400);
  await reviewer("role", { id, role: "admin" }, 403);
  await reviewer("invite", { label: "No" }, 403);
  await reviewer("logout", {});
  await reviewer("login", { username: "eli", password: credentials.password });
  await update(reviewer, (t) => (t.title = "Other"), 403);
  await update(reviewer, (t) => (t.s = 1), 403);
  await update(
    reviewer,
    (t, i) => {
      approve(t, i);
      t.date = "2029-01-01";
    },
    403,
  );
  await update(author, (t) => (t.reviewer = -1), 200);
  await update(reviewer, approve, 403);
  await update(author, (t) => (t.reviewer = 1), 200);
  await update(
    reviewer,
    (task, slot) => {
      approve(task, slot);
      task.events
        .at(-1)
        .push({
          at: Date.now(),
          goalCount: 1,
          product: 1,
          alternatives: "Future check",
        });
    },
    409,
  );
  await update(reviewer, approve, 200);
  await update(
    author,
    (t) => {
      t.events[0][4].output = "Different";
    },
    400,
  );
  await update(
    author,
    (t) => {
      t.output = "Different";
    },
    400,
  );
  const latest = await reviewer("state");
  const firstDecision = latest.shared.tasks[0].events[0];
  assert.equal(firstDecision[4].output, "First version");
  await author("role", { id, role: "viewer", previous: "reviewer" });
  const currentDecision = async () => (await author("state")).shared.tasks[0].decision;
  assert.equal(await currentDecision(), "Earlier decision · review updated work");
  await update(author, t => { t.title = "Edit without reopening"; }, 400);
  await author("role", { id, role: "reviewer", previous: "viewer" });
  assert.equal(await currentDecision(), "Earlier decision · review updated work");
  await author("role", { id, role: "viewer", previous: "reviewer" });
  await update(author, t => {
    t.s = 1;
    t.decision = "";
    t.reviewer = 0;
  }, 200);
  await update(author, t => {
    t.versions = [t.output];
    t.output = "Revised pricing";
    t.s = 2;
  }, 200);
  await update(reviewer, approve, 403);
  await update(author, approve, 200);
  await update(author, approve, 400);
  await update(author, t => { t.s = 1; }, 200);
  assert.equal(await currentDecision(), "Earlier decision · review updated work");
  const final = await reviewer("state");
  const decisions = final.shared.tasks[0].events.filter(e => e[3] === "decision");
  assert.equal(decisions.length, 2);
  assert.deepEqual(decisions[0], firstDecision);
  assert.deepEqual(decisions.map(e => final.accounts[e[0]].name), ["Eli", "Sam"]);
  assert.equal(decisions[1][4].output, "Revised pricing");
  await author("role", { id, role: "reviewer", previous: "viewer" });
  await update(author, t => { t.s = 2; t.reviewer = 1; }, 200);
  await update(reviewer, approve, 200);
  assert.equal(await currentDecision(), "Approved");
  await author("remove", { id, previous: "reviewer" });
  assert.equal(await currentDecision(), "Earlier decision · review updated work");
});

test("Assignment eligibility, watcher inbox, legacy saves and workspace boundaries", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const owner = client(server),
    other = client(server);
  await owner("setup", credentials);
  const { code } = await owner("invite", { label: "Reader" });
  await other("join", {
    ...credentials,
    username: "reader",
    name: "Veritas",
    code,
  });
  const id = (await other("state")).accounts[1].id;
  const role = (role) => owner("role", { id, role });
  const original = {
    id: 1,
    p: 0,
    type: 0,
    title: "Arrange lunch",
    s: 0,
    owner: 0,
    reviewer: -1,
    minutes: 0,
    date: "",
    bin: "",
    checks: [],
    events: [],
  };
  const save = async (s, task, status = 200, workspace = s.workspace) =>
    owner(
      "save",
      {
        workspace,
        revision: s.revision,
        version: s.version,
        name: s.accounts[0].name,
        data: {
          ...s.prefs,
          projects: ["Events"],
          types: ["Planning"],
          templates: [],
          messages: [],
          tasks: [task],
        },
      },
      status,
    );
  await save(await owner("state"), original);
  await role("viewer");
  let state = await owner("state");
  const viewerState = await other("state");
  const ref = {
    origin: "linear",
    externalId: "A-1",
    repo: "",
    batch: crypto.randomUUID(),
    project: 0,
    title: original.title,
    type: 0,
  };
  await other(
    "save",
    {
      ...viewerState,
      name: viewerState.accounts[1].name,
      data: {
        ...viewerState.prefs,
        ...viewerState.shared,
        tasks: [original, { ...original, id: 2, importRef: ref }],
      },
    },
    403,
  );
  await save(state, { ...original, owner: 1 }, 400);
  await save(state, { ...original, reviewer: 1 }, 400);
  await save(state, { ...original, executor: "Veritas" }, 400);
  await save(state, { ...original, watchers: [id, id] }, 400);
  await save(state, { ...original, watchers: [crypto.randomUUID()] }, 400);
  await save(state, original, 404, crypto.randomUUID());
  await save(state, { ...original, watchers: [id] });
  await save(state, original, 409);
  const reader = await other("state");
  assert.deepEqual(reader.prefs.alerts, [1]);
  assert.equal(reader.shared.tasks[0].owner, 0);
  assert.equal(reader.shared.tasks[0].executor, undefined);
  await save(await owner("state"), {
    ...original,
    title: "Arrange lunch tomorrow",
  });
  assert.deepEqual((await owner("state")).shared.tasks[0].watchers, [id]);
  await role("reviewer");
  state = await owner("state");
  await save(state, { ...original, owner: 1 }, 400);
  await save(state, { ...original, reviewer: 1 });
  await role("member");
  await save(await owner("state"), { ...original, owner: 1 });
  await owner("remove", { id });
  state = await owner("state");
  assert.equal(state.shared.tasks[0].owner, 1);
  await save(state, { ...original, title: "Keep historical owner", owner: 1 });
  await save(await owner("state"), { ...original, watchers: [] });
  state = await owner("state");
  await save(state, { ...original, watchers: [id] }, 400);
  await save(state, { ...original, owner: 1 }, 400);
  await save(state, { ...original, reviewer: 1 }, 400);
});

test("Workspace audit limits access, isolates values and pages through simultaneous shared changes", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const owner = client(server),
    member = client(server);
  await owner("audit", {}, 401);
  await owner("setup", credentials);
  const { code } = await owner("invite", { label: "Private invitation" });
  await member("join", { ...credentials, username: "teammate", code });
  await member("audit", {}, 403);
  const s = await owner("state"),
    id = s.accounts[1].id;
  await owner("role", { id, role: "admin" });
  await member("audit", {});
  await owner("role", { id, role: "member" });
  await member("audit", {}, 403);
  await owner("audit", { category: "unknown" }, 400);
  const fresh = await owner("state");
  const data = {
    ...fresh.prefs,
    projects: ["Project"],
    types: ["Writing"],
    messages: [],
    templates: [],
    tasks: [],
  };
  const first = await owner("save", { ...fresh, name: credentials.name, data });
  const skill = {
    id: crypto.randomUUID(),
    kind: "Skill",
    name: "private-skill",
    summary: "Private summary",
    body: "Private instructions",
    examples: "",
    tests: "",
    references: [],
    sops: [],
  };
  const edit = {
    ...first,
    mutation: crypto.randomUUID(),
    name: credentials.name,
    data: { ...data, resources: [skill] },
  };
  const guard = new DatabaseSync(pathJoin(server.dir, "veritas.sqlite"));
  guard.exec(
    "CREATE TRIGGER audit_outage BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'offline'); END",
  );
  await owner("save", edit, 500);
  assert.equal((await owner("state")).revision, first.revision);
  guard.exec("DROP TRIGGER audit_outage");
  guard.close();
  const done = await owner("save", edit);
  assert.deepEqual(await owner("save", edit), done);
  const changed = await owner("save", {
    ...done,
    name: credentials.name,
    data: { ...data, resources: [{ ...skill, body: "Private replacement" }] },
  });
  await owner("save", {
    ...changed,
    name: credentials.name,
    data: { ...data, resources: [] },
  });
  const workspaceEvents = (await owner("audit", { category: "workspace" }))
    .items;
  assert.deepEqual(
    workspaceEvents
      .filter((e) => e.target === skill.id)
      .map((e) => e.action)
      .sort(),
    ["addSkill", "editSkill", "removeSkill"],
  );
  const msg = {
    action: "send",
    workspace: s.workspace,
    project: 0,
    task: null,
    body: "Private message",
  };
  for (let i = 0; i < 28; i++)
    await member("room", { ...msg, request: crypto.randomUUID() });
  const sql = new DatabaseSync(pathJoin(server.dir, "veritas.sqlite"));
  sql.exec("UPDATE room_messages SET at=123456");
  sql.close();
  const page = await owner("audit", { category: "messages", actor: id });
  assert.equal(page.items.length, 25);
  const tail = await owner("audit", {
    category: "messages",
    actor: id,
    before: page.before,
  });
  assert.equal(tail.before, null);
  assert.equal(
    new Set([...page.items, ...tail.items].map((e) => e.key)).size,
    28,
  );
  assert(!JSON.stringify(page).includes(msg.body));
  const events = await owner("audit", {});
  assert(!JSON.stringify(events).includes(code));
  assert(!JSON.stringify(events).includes("Private"));
  assert.deepEqual(
    events.items.filter((e) => e.action === "addSkill").map((e) => e.target),
    [skill.id],
  );
  assert.equal(events.items.filter((e) => e.action === "role").length, 2);
  const file = pathJoin(server.dir, "audit-backup.json");
  backupWorkspace(server.dir, file);
  restoreWorkspace(file, pathJoin(server.dir, "restored"));
  await server.restart();
  assert.deepEqual(await owner("audit", {}), events);
});

test("Owners inspect a redacted task audit by keyboard on phone and desktop", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  await signup(page, server.url);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Private title");
  await page.click(".screen .primary");
  await synced(page);
  await page.click("article h1");
  await page.fill("[name=title]", "Another title");
  await page.click("#actions .primary");
  await synced(page);
  await page.evaluate(() => go("settings", 7));
  const log = page.locator("vk-audit-log");
  await log.locator("summary").press("Enter");
  await log
    .getByText("Signed in", { exact: true })
    .or(log.getByText("Created owner account"))
    .first()
    .waitFor();
  await log.locator("[name=category]").selectOption("tasks");
  await log.getByText(/Updated task · VK-/).waitFor();
  assert.equal(await log.locator("li").count(), 2);
  assert.equal(await log.locator("button").last().isVisible(), false);
  assert.doesNotMatch(await log.innerText(), /Private title|Another title/);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await log.scrollIntoViewIfNeeded();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.AUDIT_DIR)
      await page.screenshot({
        path: pathJoin(process.env.AUDIT_DIR, width + ".png"),
      });
  }
});

test("All twelve member role transitions preserve the owner and record the acting account", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const owner = client(host), participant = client(host);
  await owner("setup", credentials);
  const { code } = await owner("invite", { label: "Launch" });
  await participant("join", { ...credentials, code, username: "launch" });
  const { accounts } = await owner("state");
  const ownerId = accounts[0].id, id = accounts[1].id;
  const roles = ["member", "reviewer", "admin", "viewer"];
  const move = async (previous, role) => {
    await owner("role", { id, previous, role });
    const { accounts: after } = await participant("state");
    assert.equal(after[0].role, "owner");
    assert.equal(after[0].id, ownerId);
    assert.equal(after[1].id, id);
    assert.equal(after[1].role, role);
  };
  // For each pair walk both directions, returning to the starting role.
  for (let i = 0; i < roles.length; i++) {
    const current = roles[i];
    await participant("role", { id, role: "owner" }, 403);
    for (const next of roles.slice(i + 2)) {
      await move(current, next);
      await move(next, current);
    }
    if (i + 1 < roles.length) await move(current, roles[i + 1]);
  }
  for (let i = roles.length - 1; i > 0; i--) await move(roles[i], roles[i - 1]);
  await owner("role", { id: ownerId, role: "member" }, 400);
  await owner("remove", { id: ownerId }, 400);
  await owner("remove", { id, previous: "member" });
  const audit = await owner("audit", { category: "access" });
  const changes = audit.items.filter((e) => ["role", "remove"].includes(e.action));
  assert.equal(changes.filter((e) => e.action === "role").length, 12);
  assert.equal(changes.filter((e) => e.action === "remove").length, 1);
  assert.ok(changes.every((e) => e.target === id && e.actor === ownerId));
  assert.equal((await owner("state")).accounts[0].role, "owner");
});

test("Concurrent reviewer decisions leave one attributed outcome and reject stale retries", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const author = client(server), first = client(server), second = client(server);
  await author("setup", credentials);
  const { code } = await author("invite", { label: "Eli" });
  const reviewer = { ...credentials, name: "Eli Park", username: "eli" };
  await first("join", { ...reviewer, code });
  await second("login", reviewer);
  const initial = await author("state");
  const data = {
    ...initial.prefs, projects: ["Launch"], types: ["Content"], messages: [], templates: [],
    tasks: [1, 2].map(id => ({
      id, title: "Release notes " + id, p: 0, type: 0, owner: 0, reviewer: 1, s: 2,
      date: "", minutes: 0, bin: "", checks: [], events: [], output: "Draft " + id,
    })),
  };
  await author("save", { ...initial, name: credentials.name, data });
  const token = await author("issueToken", { revision: (await author("state")).revision, label: "Counts" });
  const { reviewEvidence } = await import("../public/review.js");
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(server.url);
  await submitLogin(page, credentials.username);
  for (const index of [0, 1]) {
    const requests = await Promise.all([first, second].map(async (session, i) => {
      const state = await session("state");
      const data = { ...state.shared, ...state.prefs };
      const item = data.tasks[index];
      const approve = index === i;
      const decision = approve ? "Approved" : "Changes requested";
      item.events.push([state.slot, decision + " · Reviewed draft " + item.id, "today", "decision", reviewEvidence(item)]);
      item.decision = decision;
      item.s = approve ? 3 : 1;
      return { session, decision, body: { ...state, name: reviewer.name, data } };
    }));
    assert.equal(requests[0].body.revision, requests[1].body.revision);
    const denied = await fetch(server.url + "/api/save", {
      method: "POST", headers: { authorization: "Bearer " + token.code, "content-type": "application/json" },
      body: JSON.stringify(requests[index].body),
    });
    assert.equal(denied.status, 403);
    const statuses = await Promise.all(requests.map(r => r.session("save", r.body, [200, 409])));
    assert.deepEqual([...statuses].sort(), [200, 409]);
    const winner = requests[statuses.indexOf(200)];
    for (const r of requests) await r.session("save", r.body, 409);
    const latest = await author("state");
    const task = latest.shared.tasks[index];
    assert.equal(task.decision, winner.decision);
    const decisions = task.events.filter(e => e[3] === "decision");
    assert.equal(decisions.length, 1);
    assert.equal(latest.accounts[decisions[0][0]].name, reviewer.name);
    assert.equal(decisions[0][4].output, "Draft " + task.id);
    await page.goto(server.url + "/#task/" + task.id + "?tab=results&decision=1");
    await page.reload();
    const entry = page.locator("vk-decisions .decision");
    await entry.waitFor();
    assert.equal(await entry.count(), 1);
    const text = await entry.innerText();
    assert.ok(text.includes(reviewer.name) && text.includes(winner.decision), text);
  }
});

test("Task preview matches the provider request and rejects changes to reviewed instructions", async t => {
  const received = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    received.push(JSON.parse(body).messages);
    res.end(JSON.stringify({choices: [{message: {content: "Ready to review"}}]}));
  }).listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => provider.close());
  const host = await start({ VERITAS_HARNESS_URL: "http://127.0.0.1:" + provider.address().port + "/v1/chat/completions" });
  t.after(() => host.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await signup(page, host.url);
  const configure = revision => page.evaluate(revision => api("agent/controls", {
    action: "configure", revision, approve: false, limit: 0, hard: false,
    profiles: { "My harness": "Check dates " + revision },
  }), revision);
  await configure(0);
  await page.evaluate(() => {
    db.tasks = ["Check pricing", "Unrelated task"].map((title, i) => ({
      id: i + 1, title, p: 0, owner: -1, reviewer: -1, s: 0, type: 0,
      minutes: 0, date: "", bin: "", checks: [], events: [],
      desc: "Private notes at /Users/sample/launch and password=fixture",
    }));
    commit();
  });
  await synced(page);
  await page.evaluate(() => openTask(1));
  await page.click(".chat-launch");
  await page.selectOption(".agent-choice", "My harness");
  const input = page.locator("form[data-form=chat] textarea");
  await input.fill("Which dates need review?");
  await page.click(".cloud-preview summary");
  const preview = page.locator(".cloud-preview pre");
  await preview.filter({hasText:"Check dates 0"}).waitFor();
  const before = await preview.innerText();
  assert.match(before, process.env.VERITAS_TEST_NATIVE
    ? /Provider instructions\nThis request sends the reviewed context to a model on this host\.\n\nCheck dates 0/
    : /Provider instructions\nCheck dates 0/);
  assert.match(before, /Check pricing/);
  assert.match(before, /withheld/);
  assert.doesNotMatch(before, /Unrelated|Users|fixture|Private notes|"role"/);
  assert.match(before, /You\nWhich dates need review\?$/);
  assert.equal(received.length, 0);
  await input.press("Enter");
  await page.getByText("Ready to review", {exact: true}).waitFor();
  assert.equal(received.length, 1);
  const [policy, reference, message] = received[0];
  assert.deepEqual(policy, { role: "user", content: "Check dates 0" });
  assert.match(reference.content, /Check pricing/);
  assert.match(reference.content, /withheld/);
  assert.doesNotMatch(reference.content, /Unrelated|Users|fixture|Private notes/);
  assert.deepEqual(message, { role: "user", content: "Which dates need review?" });
  await input.fill("Check the follow-up");
  await page.click(".cloud-preview summary");
  await preview.filter({hasText:"Check the follow-up"}).waitFor();
  await configure(1);
  const rejection = page.waitForResponse(r => r.url().endsWith("/agent/launch"));
  await input.press("Enter");
  assert.equal((await rejection).status(), 409);
  assert.equal(received.length, 1);

  const review = page.getByRole("button", { name: "Review as work product" });
  await review.click();
  const editor = page.locator('form[data-form="output"]');
  const work = editor.locator("textarea");
  assert.match(await work.inputValue(), /^Ready to review\n\nFrom My harness · Chat attempt /);
  assert.equal(await page.evaluate(() => task().output ?? ""), "");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await page.evaluate(() => task().output ?? ""), "");
  await page.locator(".chat-launch").click();
  await review.click();
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await synced(page);
  assert.match(await page.evaluate(() => task().output), /^Ready to review/);
});
