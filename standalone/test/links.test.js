import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { isAbsolute, join, relative } from "node:path";
import { mkdir } from "node:fs/promises";
import { backupWorkspace, restoreWorkspace } from "../store.js";
import { execFileSync } from "node:child_process";
import { boardAccounts, readPrivateFixture, start, credentials, synced, openBoard } from "./support.js";
import { linkError } from "../public/links.js";

const edge = (target, kind = "dependsOn") => ({ v: 1, kind, target });

async function restoredTasks(t, server, native) {
  const file = join(server.dir, "copy.json");
  const dest = join(server.dir, "recovered");
  if (!native) {
    backupWorkspace(server.dir, file);
    restoreWorkspace(file, dest);
    const sql = new DatabaseSync(join(dest, "veritas.sqlite"), { readOnly: true });
    try {
      return JSON.parse(sql.prepare("SELECT data FROM board").get().data).tasks;
    } finally {
      sql.close();
    }
  }
  const vk = process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE;
  const run = (data, ...args) => JSON.parse(execFileSync(vk, args, {
    env: { PATH: "", HOME: server.dir, VERITAS_DATA: data }, encoding: "utf8", timeout: 10_000,
  }));
  run(server.dir, "backup", file);
  run(server.dir, "restore", file, dest);
  const { keyFile } = run(dest, "reset", credentials.username);
  const within = relative(dest, keyFile);
  assert.ok(within && !within.startsWith("..") && !isAbsolute(within));
  const code = readPrivateFixture(keyFile).trim();
  const restored = await start({ VERITAS_DATA: dest });
  try {
    const accounts = await boardAccounts(t, restored);
    const owner = await accounts.auth("recover", { ...credentials, code, password: "Fictional replacement phrase 42" });
    return (await accounts.read(owner)).shared.tasks;
  } finally {
    await restored.close();
  }
}

async function setup(t) {
  const server = await start();
  t.after(() => server.close());
  const accounts = await boardAccounts(t, server);
  const owner = await accounts.auth("setup", credentials);
  const state = () => accounts.read(owner);
  const admin = (action, input) => accounts.admin(owner, action, input);
  const initial = await state();
  const { workspace } = initial;
  const data = {
    ...initial.prefs,
    projects: ["One", "Two"],
    types: ["Work"],
    messages: [],
    templates: [],
    tasks: [1, 2, 3].map((id) => ({
      id,
      p: id === 3 ? 1 : 0,
      title: "Task " + id,
      owner: -1,
      reviewer: -1,
      minutes: 0,
      s: 0,
      type: 0,
      checks: [],
      events: [],
      bin: "",
      date: "",
    })),
  };
  await accounts.write(owner, { ...initial, name: credentials.name, data });
  const change = async (task, target, action = "add") => {
    const { revision, version } = await state();
    return { task, action, workspace, link: edge(target), revision, version, mutation: crypto.randomUUID() };
  };
  const call = async (body, status = 200, auth = owner, path = "links") => {
    const res = await fetch(server.url + "/api/" + path, {
      method: "POST",
      headers: {
        origin: server.url,
        "x-veritas-user": auth.actor,
        cookie: auth.cookieName + "=" + auth.key,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const out = await res.json();
    assert.equal(res.status, status, JSON.stringify(out));
    return out;
  };
  const save = async (data) => {
    const current = await state();
    return accounts.write(owner, {
      ...current,
      data: { ...current.prefs, ...data },
      name: credentials.name,
    });
  };
  const history = task => call({ task }, 200, owner, "history");
  return { server, accounts, admin, history, state, workspace, change, call, save, data, owner };
}

test("Task relationships survive old clients, retries, rollback, archive and restore", async (t) => {
  const { server, history, state, workspace, change, call, save, data } =
    await setup(t);
  const list = { action: "list", task: 1, workspace };
  assert.deepEqual((await call(list)).links, []);
  const initial = await change(1, 2);
  const result = await call(initial);
  assert.deepEqual(await call(initial), result);
  await call({ ...initial, link: edge(3) }, 409);
  await call(await change(2, 3));
  const before = await state();
  await call(await change(3, 1), 400);
  await call(await change(1, 1), 400);
  await call(await change(2, 22), 400);
  await call({ ...await change(3, 1), link: edge(1, "unknown") }, 400);
  await call({ ...await change(3, 1), link: { ...edge(1), v: 2 } }, 400);
  await call(
    { ...await change(3, 1), link: { ...edge(1), workspace: crypto.randomUUID() } },
    400,
  );
  await call({ ...list, workspace: crypto.randomUUID() }, 404);
  assert.deepEqual(await state(), before);
  const invalid = structuredClone(before.shared);
  invalid.tasks[2].links = [edge(1)];
  await assert.rejects(() => save(invalid));
  assert.deepEqual(await state(), before);
  const native = process.env.VERITAS_TEST_NATIVE;
  const sql = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
  sql.exec("PRAGMA busy_timeout=4000");
  const table = native ? "workspace" : "board";
  sql.exec(`CREATE TRIGGER rollback_link BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'rollback'); END;`);
  try {
    const failure = await call(await change(1, 2, "remove"), native ? 503 : 500);
    if (native) {
      const { request, ...reply } = failure;
      assert.deepEqual(reply, {
        error: "Could not process this request.", code: "storage_failed", retryable: false,
      });
      assert.match(request, /^[\da-f-]{36}$/);
    }
  } finally {
    sql.exec("DROP TRIGGER rollback_link");
    sql.close();
  }
  assert.deepEqual(await state(), before);
  data.tasks[0].title = "Legacy client";
  await save(data);
  assert.deepEqual((await state()).shared.tasks[0].links, [edge(2)]);
  const archived = (await state()).shared;
  archived.tasks[1].bin = "archive";
  await save(archived);
  assert.deepEqual((await call(list)).links, []);
  await call({ ...list, task: 2 }, 404);
  archived.tasks[1].bin = "";
  await save(archived);
  assert.equal((await call(list)).links[0].title, "Task 2");
  const tasks = await restoredTasks(t, server, native);
  assert.deepEqual(tasks, (await state()).shared.tasks);
  assert(tasks.every((t) => t.owner === -1 && t.reviewer === -1));
  await call(await change(1, 2, "remove"));
  assert.deepEqual((await call(list)).links, []);
  assert((await history(1)).rows.some((r) => r.delta.links));
});
test("Related links stay unique across directions and survive project archive without dangling targets", async (t) => {
  const { state, workspace, change, call, save } = await setup(t);
  const add = async (from, to) => ({
    ...await change(from, to),
    link: edge(to, "related"),
  });
  const list = { workspace, action: "list", task: 1 };
  await call(await add(1, 3));
  await call(await add(3, 1), 400);
  const before = await state();
  const board = (await state()).shared;
  board.archived = [1];
  await save(board);
  assert.deepEqual((await call(list)).links, []);
  board.archived = [];
  await save(board);
  assert.equal((await call(list)).links.length, 1);
  for (const id of [1, 3]) {
    for (const unlink of [false, true]) {
      const snapshot = await state();
      const stale = structuredClone(snapshot.shared);
      stale.tasks = stale.tasks.filter(t => t.id !== id);
      if (unlink) for (const task of stale.tasks) task.links = [];
      await assert.rejects(() => save(stale), unlink ? /Archive tasks to preserve their history/ : undefined);
      assert.deepEqual(await state(), snapshot);
    }
  }
  assert.deepEqual((await state()).shared.tasks, before.shared.tasks);
  await call({ ...await change(1, 3, "remove"), link: edge(3, "related") });
  assert.deepEqual((await call(list)).links, []);
});
test("Read-only accounts can inspect active links and removed accounts cannot enumerate them", async (t) => {
  const { accounts, admin, workspace, change, call } = await setup(t);
  const { code } = await admin("invite", { label: "Reader" });
  const reader = await accounts.auth("join", {
    ...credentials,
    username: "reader",
    code,
  });
  await call(await change(1, 2));
  await admin("role", { id: reader.actor, role: "viewer" });
  const list = { action: "list", workspace, task: 2 };
  assert.equal((await call(list, 200, reader)).links[0].label, "Required by");
  await call(await change(2, 3), 403, reader);
  await admin("remove", { id: reader.actor });
  await call(list, 401, reader);
});
test("Large chains validate iteratively", () => {
  const tasks = Array.from({ length: 15000 }, (_, id) => ({
    id,
    links: id ? [edge(id - 1)] : [],
  }));
  assert.equal(linkError({ tasks }), null);
  tasks[0].links.push(edge(14999));
  assert.match(linkError({ tasks }), /cycle/);
});
for (const personal of [false, true])
  test(
    "Link tasks inline, follow both directions and unlink on " +
      (personal ? "personal" : "server") +
      " board",
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1280, height: 860 },
      });
      page.setDefaultTimeout(4500);
      await openBoard(page, server.url, personal);
      const click = async (a) => {
        await page.click('[data-a="' + a + '"]:visible');
        await synced(page);
      };
      for (const [index, title] of ["Check the monthly rate", "Update the pricing page"].entries()) {
        await page.click("header [data-a=new]");
        await page.fill(".screen [name=title]", title);
        await page.click(".screen .primary");
        await synced(page);
        if (index === 0) await click("back");
      }
      async function shot(label) {
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        if (!process.env.LINK_DIR) return;
        await mkdir(process.env.LINK_DIR, { recursive: true });
        await page.screenshot({
          path: join(
            process.env.LINK_DIR,
            label + "-" + page.viewportSize().width + ".png",
          ),
          fullPage: true,
        });
      }
      await click("more");
      await click("linkTask");
      await page.selectOption("[name=target]", "1");
      await shot("editor");
      await page.click("[data-form=linkTask] .primary");
      await synced(page);
      assert.equal(
        await page.innerText(".linked-title"),
        "Check the monthly rate",
      );
      await page.reload();
      await page.waitForSelector("header");
      await page.waitForSelector(".detail");
      assert.equal(await page.evaluate(() => task().id), 2);
      await shot("linked");
      await page.click(".linked-title");
      await page.getByText("Required by", { exact: true }).waitFor();
      await click("more");
      await click("linkTask");
      await page.selectOption("[name=target]", "2");
      await page.click("[data-form=linkTask] .primary");
      await page.getByText(/dependency cycle/).waitFor();
      await page.keyboard.press("Escape");
      await click("unlinkTask:0");
      assert.equal(await page.locator(".linked-title").count(), 0);
    },
  );

test("Command line and initialized MCP process share the web revision, access checks and idempotency receipts", async (t) => {
  const { server, state, history, owner, call: http } = await setup(t);
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const env = {
    PATH: process.env.PATH,
    PORT: new URL(server.url).port,
    VERITAS_LINK_SESSION: join(server.dir, "local-session"),
  };
  async function run(args, input = "", code = 0) {
    const native = process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE;
    const argv = args[0] === "list" ? ["links", ...args.slice(1)] : args;
    const proc = native
      ? spawn(native, argv, { env: { ...env, PATH: "" } })
      : spawn(process.execPath, ["link-client.js", ...args], { env });
    let out = "",
      err = "";
    proc.stdout.on("data", (b) => (out += b));
    proc.stderr.on("data", (b) => (err += b));
    proc.stdin.end(input);
    const [status] = await once(proc, "close");
    assert.equal(status, code, err);
    assert(!out.includes("vk7=") && !err.includes("vk7="));
    return out.trim()
      ? out
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  }
  await run(["login", credentials.username], credentials.password + "\n");
  const call = (id, name, args) => ({
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
  let lines;
  for (const [kind, inverse] of [
    ["dependsOn", "Required by"],
    ["related", "Related to"],
    ["verifies", "Verified by"],
  ]) {
    const [list] = await run(["list", "1"]);
    const mutation = crypto.randomUUID();
    const args = [
      "add",
      "1",
      kind,
      "2",
      list.revision,
      list.version,
      mutation,
    ];
    const [written] = await run(args);
    assert.deepEqual(await run(args), [written]);
    assert.equal((await state()).shared.tasks[0].links[0].kind, kind);
    const query = call(3, "list_task_links", { task: 2 });
    const remove = {
      task: 1,
      action: "remove",
      link: edge(2, kind),
      ...written,
      mutation: crypto.randomUUID(),
    };
    lines = [
      query,
      {
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      query,
      call(4, "change_task_link", { ...remove, workspace: crypto.randomUUID() }),
      call(5, "change_task_link", remove),
      call(6, "change_task_link", remove),
      call(7, "change_task_link", { ...remove, mutation: crypto.randomUUID() }),
      call(8, "list_task_links", { task: 2 }),
    ];
    const res = await run(
      ["mcp"],
      lines.map((x) => JSON.stringify({ jsonrpc: "2.0", ...x })).join("\n") +
        "\n",
    );
    assert.equal(res[0].error.code, -32002);
    assert.equal(res[1].result.protocolVersion, "2025-06-18");
    assert.equal(res[2].result.tools.length, 2);
    assert.equal(res[3].result.structuredContent.links[0].label, inverse);
    assert.equal(res[4].error.code, -32602);
    assert.equal(res[5].result.structuredContent.revision, written.revision + 1);
    assert.deepEqual(res[5].result, res[6].result);
    assert(res[7].result.isError);
    assert.deepEqual(res[8].result.structuredContent.links, []);
  }
  const [current] = await run(["assignments", 1]);
  const patch = {
    owner: current.members[0].id,
    watchers: [current.members[0].id],
  };
  const edit = {
    task: 1,
    revision: current.revision,
    version: current.version,
    patch,
    mutation: crypto.randomUUID(),
  };
  const [updated] = await run([
    "assign",
    1,
    edit.revision,
    edit.version,
    JSON.stringify(patch),
    edit.mutation,
  ]);
  const conversation = (...calls) =>
    [...lines.slice(1, 4), ...calls]
      .map((x) => JSON.stringify({ jsonrpc: "2.0", ...x }))
      .join("\n") + "\n";
  const combined = await run(["mcp", "--tasks", "--assignments"], conversation());
  assert.deepEqual(combined[1].result.tools.map((tool) => tool.name).sort(), [
    "change_task_assignments", "change_task_fields", "change_task_link",
    "get_task_assignments", "get_task_fields", "list_task_links",
  ]);
  const inspect = call(3, "get_task_assignments", { task: 1 });
  const disabled = await run(["mcp"], conversation(inspect));
  assert.equal(disabled[2].error.code, -32602);
  const response = await run(
    ["mcp", "--assignments"],
    conversation(
      inspect,
      call(4, "change_task_assignments", edit),
      call(5, "change_task_assignments", {
        ...edit,
        mutation: crypto.randomUUID(),
      }),
      call(6, "change_task_assignments", {
        ...updated,
        task: 1,
        patch: { watchers: [] },
        mutation: crypto.randomUUID(),
      }),
    ),
  );
  assert.equal(response[1].result.tools.length, 4);
  assert.deepEqual(response[2].result.structuredContent, {
    ...current,
    ...updated,
    ...patch,
  });
  assert.deepEqual(response[3].result.structuredContent, updated);
  assert(response[4].result.isError);
  assert.equal(
    response[5].result.structuredContent.revision,
    updated.revision + 1,
  );
  assert.deepEqual((await state()).shared.tasks[0].watchers, []);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(server.url + "/tasks/VK-1");
  await page.fill("[name=username]", credentials.username);
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate button.primary");
  await page.waitForSelector('.detail h1:has-text("Task 1")');
  await synced(page);
  const [task] = await run(["task", 1]);
  assert.equal(task.title, "Task 1");
  const update = {
    task: 1,
    revision: task.revision,
    version: task.version,
    mutation: crypto.randomUUID(),
    patch: { title: "Release notes", desc: "Draft first", date: "2028-02-29" },
  };
  const [receipt] = await run(
    ["edit", 1, task.revision, task.version, update.mutation],
    JSON.stringify(update.patch),
  );
  await page.waitForSelector('.detail h1:has-text("Release notes")');
  await page.getByText("Draft first", { exact: true }).waitFor();
  await page.waitForFunction(
    () => db.tasks.find((t) => t.id === 1).date === "2028-02-29",
  );
  const readTask = call(3, "get_task_fields", { task: 1 });
  const retry = call(4, "change_task_fields", update);
  const off = await run(
    ["mcp", "--assignments"],
    conversation(readTask, retry),
  );
  assert.equal(off[2].error.code, -32602);
  assert.equal(off[3].error.code, -32602);
  const second = {
    ...receipt,
    task: 1,
    mutation: crypto.randomUUID(),
    patch: { date: "" },
  };
  const results = await run(
    ["mcp", "--tasks"],
    conversation(
      readTask,
      retry,
      call(5, "change_task_fields", { ...update, patch: { date: "" } }),
      call(6, "change_task_fields", {
        ...update,
        mutation: crypto.randomUUID(),
      }),
      call(7, "change_task_fields", second),
    ),
  );
  assert.deepEqual(results[2].result.structuredContent, {
    ...task,
    ...update.patch,
    ...receipt,
  });
  assert.deepEqual(results[3].result.structuredContent, receipt);
  assert(results[4].result.isError);
  assert(results[5].result.isError);
  await page.waitForFunction(
    () => db.tasks.find((t) => t.id === 1).date === "",
  );
  const cleared = results[6].result.structuredContent;
  assert.equal(cleared.revision, task.revision + 2);
  assert.deepEqual(
    await http(
      { ...second, action: "edit", workspace: task.workspace },
      200,
      owner,
      "tasks",
    ),
    cleared,
  );
  const rows = (await history(1)).rows.filter((r) => r.revision > task.revision);
  assert.equal(rows.length, 2);
  assert(rows.every((r) => r.actor === owner.actor));
  assert.deepEqual(rows[1].delta.title, ["Task 1", "Release notes"]);
  assert.deepEqual(rows[0].delta.date, ["2028-02-29", ""]);
  assert.equal((await state()).shared.tasks[0].owner, 0);
  await run(["logout"]);
  await run(["list", 1], "", 1);
});
test("Assignment patches resolve workspace UUIDs, respect roles and preserve links", async (t) => {
  const { accounts, admin, history, workspace, call, owner, state, save, change } =
    await setup(t);
  const { code } = await admin("invite", { label: "Reader" });
  const reader = await accounts.auth("join", {
    ...credentials,
    username: "reader",
    code,
  });
  await admin("role", { id: reader.actor, role: "viewer" });
  await call(await change(1, 2));
  const send = (input, status, auth) =>
    call(input, status, auth, "assignments");
  const list = { task: 1, action: "list", workspace };
  await send(list, 200, reader);
  const before = await send(list);
  assert.equal(before.owner, null);
  assert.deepEqual(Object.keys(before.members[0]).sort(), [
    "id",
    "role",
    "username",
  ]);
  const request = {
    ...list,
    action: "assign",
    mutation: crypto.randomUUID(),
    revision: before.revision,
    version: before.version,
    patch: { owner: owner.actor, watchers: [reader.actor] },
  };
  await send(request, 403, reader);
  for (const patch of [
    {},
    { owner: 0 },
    { owner: reader.actor },
    { reviewer: reader.actor },
    { owner: crypto.randomUUID() },
    { watchers: [reader.actor, reader.actor] },
    { executor: "Veritas" },
  ])
    await send({ ...request, patch }, 400);
  await send({ ...request, workspace: crypto.randomUUID() }, 404);
  const result = await send(request);
  assert.deepEqual(await send(request), result);
  assert.equal((await state()).shared.tasks[0].links.length, 1);
  assert((await history(1)).rows.some((r) => r.delta.owner));
  await send({ ...request, patch: { owner: null } }, 409);
  const next = {
    ...request,
    ...result,
    mutation: crypto.randomUUID(),
    patch: { owner: null },
  };
  await send(next);
  assert.deepEqual((await send(list)).watchers, [reader.actor]);
  assert.equal((await state()).shared.tasks[0].owner, -1);
  const data = (await state()).shared;
  data.archived = [0];
  await save(data);
  await send(list, 404);
  await send(
    {
      ...next,
      revision: (await state()).revision,
      version: (await state()).version,
      mutation: crypto.randomUUID(),
    },
    404,
  );
});
test("Task field edits reject unsafe, stale or inaccessible changes without a journal entry", async (t) => {
  const { accounts, admin, history, workspace, call, state, save } = await setup(t);
  const { code } = await admin("invite", { label: "Reader" });
  const reader = await accounts.auth("join", {
    ...credentials,
    username: "reader",
    code,
  });
  await admin("role", { id: reader.actor, role: "viewer" });
  const send = (input, status, auth) => call(input, status, auth, "tasks");
  const list = { workspace, action: "list", task: 1 };
  const { revision, version } = await send(list);
  const edit = {
    ...list,
    action: "edit",
    patch: { title: "Updated" },
    revision,
    version,
    mutation: crypto.randomUUID(),
  };
  const before = await history(1);
  await send(edit, 403, reader);
  await send({ ...edit, patch: { title: "Task 1" } }, 400);
  for (const patch of [
    {},
    { title: " " },
    { owner: 0 },
    { date: "2027-02-29" },
    { desc: 42 },
    { s: 3 },
    { title: "Updated", executor: "Veritas" },
  ])
    await send({ ...edit, patch }, 400);
  assert.equal((await state()).revision, revision);
  assert.deepEqual(await history(1), before);
  const data = (await state()).shared;
  data.tasks[0].bin = "archive";
  data.tasks[1].s = 3;
  await save(data);
  await send(list, 404);
  const now = await state();
  const latest = { ...edit, version: now.version, revision: now.revision };
  await send(latest, 404);
  await send({ ...latest, task: 2 }, 400);
  assert.equal((await state()).revision, now.revision);
});

test("Two authenticated task writers racing on one revision produce one commit and one conflict", async (t) => {
  const { server, accounts, admin, workspace, owner, state, call } = await setup(t);
  const { code } = await admin("invite", { label: "Other writer" });
  const member = await accounts.auth("join", {
    ...credentials,
    username: "otherwriter",
    code,
  });
  const writers = [owner, member];
  const list = { workspace, task: 1, action: "list" };
  const snapshots = await Promise.all(
    writers.map((auth) => call(list, 200, auth, "tasks")),
  );
  const titles = ["First proposal", "Second proposal"];
  const responses = await Promise.all(
    writers.map((auth, i) =>
      fetch(server.url + "/api/tasks", {
        method: "POST",
        headers: {
          origin: server.url,
          "x-veritas-user": auth.actor,
          cookie: auth.cookieName + "=" + auth.key,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          ...list,
          action: "edit",
          revision: snapshots[i].revision,
          version: snapshots[i].version,
          patch: { title: titles[i] },
          mutation: crypto.randomUUID(),
        }),
      }),
    ),
  );
  const statuses = responses.map((response) => response.status);
  assert.deepEqual([...statuses].sort(), [200, 409]);
  assert.equal((await state()).revision, snapshots[0].revision + 1);
  assert.equal((await state()).shared.tasks[0].title, titles[statuses.indexOf(200)]);
});

test("Link lists and dependency counts exclude archived tasks and projects", async (t) => {
  const { waitingOn } = await import("../public/links.js");
  const { state, call, change, workspace, save } = await setup(t);
  await call(await change(1, 2));
  await call(await change(1, 3));
  const check = async (ids) => {
    const board = (await state()).shared;
    const rows = new Map(board.tasks.map((task) => [task.id, task]));
    const result = await call({ workspace, action: "list", task: 1 });
    assert.deepEqual(Object.keys(result).sort(), ["links", "revision", "version"]);
    assert.deepEqual(result.links.map((row) => row.other), ids);
    assert.deepEqual(waitingOn(rows.get(1), rows, board).map((task) => task.id), ids);
    for (const id of [2, 3]) {
      if (!ids.includes(id)) assert.ok(!JSON.stringify(result).includes("Task " + id));
    }
  };
  await check([2, 3]);
  const board = (await state()).shared;
  board.archived = [1];
  await save(board);
  await check([2]);
  board.tasks[1].bin = "archive";
  await save(board);
  await check([]);
  board.archived = [];
  await save(board);
  await check([3]);
});
