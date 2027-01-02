import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile, chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { joinAsEli, launch, signup, start, synced, watchPage } from "./support.js";

const native = process.env.VERITAS_TEST_NATIVE;

/** Run one MCP conversation as the client would, with only the token file. */
async function converse(host, file, calls, args = ["mcp", "--agent"]) {
  const child = spawn(native, args, {
    env: { PATH: process.env.PATH, PORT: new URL(host.url).port, VERITAS_AGENT_TOKEN_FILE: file },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "", problem = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (problem += data));
  const messages = [
    { id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
    { method: "notifications/initialized" },
    { id: 1, method: "tools/list" },
    ...calls.map(([name, input = {}], i) => ({
      id: i + 2, method: "tools/call", params: { name, arguments: input },
    })),
  ];
  child.stdin.on("error", () => {});
  child.stdin.end(messages.map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n").join(""));
  const code = await new Promise((done) => child.on("close", done));
  if (code) return { code, problem };
  const replies = output.trim().split("\n").map((line) => JSON.parse(line));
  return {
    tools: replies[1].result.tools,
    results: replies.slice(2).map((r) => r.result ?? r),
  };
}

test("An agent token works in one project under its own name", { skip: !native }, async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  watchPage(t, page);
  await signup(page, host.url);
  // The Inbox appears once a board has a second member.
  const invite = await page.evaluate(async () => (await api("invite", { label: "Teammate" })).code);
  const other = await browser.newContext();
  await joinAsEli(await other.newPage(), host.url, invite);
  await other.close();
  await page.reload();
  await page.waitForSelector("header");
  await synced(page);
  await page.evaluate(() => {
    db.projects.splice(0, db.projects.length, "Launch", "Private");
    commit();
  });
  await synced(page);

  async function token(name, project, skip = []) {
    await page.goto(host.url + "/#settings/multi-user");
    const form = page.locator("[data-form=issueToken]");
    await form.waitFor();
    assert.equal(await form.locator("[data-agent-scope]").isVisible(), false);
    await form.locator("[name=label]").fill(name);
    if (project) {
      await form.locator("[name=project]").selectOption({ label: "Work in " + project });
      for (const permission of skip) await form.locator(`[value=${permission}]`).uncheck();
      if (process.env.AGENT_SHOT && name === "Atlas")
        await form.screenshot({ path: process.env.AGENT_SHOT + "-form.png" });
    }
    await form.locator("button").click();
    const code = await page.locator("dialog code").innerText();
    await page.click("dialog .primary");
    const file = join(host.dir, name + "-token");
    await writeFile(file, code + "\n", { mode: 0o600 });
    await page.getByText(name + " · ").first().waitFor();
    return file;
  }
  const atlas = await token("Atlas", "Launch");
  const reader = await token("Reader", "Private", ["create", "comment"]);
  const counts = await token("Counts");
  await page.getByText("Atlas · Launch: read, create, comment").waitFor();
  await page.getByText("Counts · board totals").waitFor();

  const request = crypto.randomUUID();
  const made = await converse(host, atlas, [
    ["get_access"],
    ["list_tasks"],
    ["create_task", { request, title: "Write the launch brief", checks: ["Pricing"] }],
    ["create_task", { request, title: "Write the launch brief", checks: ["Pricing"] }],
    ["create_task", { request, title: "Something else" }],
    ["search_tasks", { query: "launch brief" }],
  ]);
  assert.deepEqual(made.tools.map((tool) => tool.name),
    ["get_access", "get_inbox", "list_tasks", "search_tasks", "get_task", "create_task", "add_comment", "acknowledge_inbox"]);
  assert(made.tools.every((tool) => !("permission" in tool)));
  const [access, empty, first, again, clash, found] = made.results;
  assert.equal(access.structuredContent.authorizedBy, "Sam Lee");
  assert.deepEqual(empty.structuredContent.tasks, []);
  const { task } = first.structuredContent;
  assert.equal(again.structuredContent.task, task);
  assert.equal(clash.isError, true);
  assert.equal(clash.structuredContent.error.code, "request_id_used");
  assert.equal(found.structuredContent.total, 1);

  const noted = await converse(host, atlas, [
    ["add_comment", { request: crypto.randomUUID(), task, body: "Draft ready. @samlee please look." }],
    ["get_task", { task }],
  ]);
  assert.equal(noted.results[1].structuredContent.comments[0].author, "Atlas");

  const limited = await converse(host, reader, [
    ["get_task", { task }],
    ["create_task", { request: crypto.randomUUID(), title: "No" }],
  ]);
  assert.deepEqual(limited.tools.map((tool) => tool.name),
    ["get_access", "get_inbox", "list_tasks", "search_tasks", "get_task", "acknowledge_inbox"]);
  assert.equal(limited.results[0].structuredContent.error.code, "not_found");
  assert.equal(limited.results[1].error.code, -32602);
  const totals = await converse(host, counts, []);
  assert.equal(totals.code, 1);
  assert.match(totals.problem, /sign_in_required/);

  // Only people save, complete, approve or reply in a review.
  const secret = (await readFile(atlas, "utf8")).trim();
  for (const route of ["save", "workspace", "reviews", "room", "state", "agents"]) {
    const reply = await fetch(host.url + "/api/" + route, {
      method: route === "state" ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + secret },
      ...(route === "state" ? {} : { body: JSON.stringify({ action: "approve", task }) }),
    });
    const body = await reply.json();
    assert.ok(route === "state" ? !body.tasks && !body.shared : reply.status >= 400, route + " " + reply.status);
  }

  // A readable token file is refused, and other routes ignore the token.
  await chmod(atlas, 0o644);
  assert.match((await converse(host, atlas, [])).problem, /private file/);
  await chmod(atlas, 0o600);

  await page.goto(host.url + "/#task/" + task);
  await page.waitForFunction(() => page === "task");
  await page.reload();
  await page.waitForSelector("header");
  await synced(page);
  assert.equal(await page.evaluate((id) => db.notices?.find((n) => n.task === id)?.agent, task), "Atlas");
  await page.waitForFunction(() => page === "task");
  await page.click('aside [data-a="go:inbox"]');
  await page.getByText(/Mentioned you · Atlas/).waitFor();
  await page.goBack();
  await page.waitForFunction(() => page === "task");
  const activity = await page.evaluate(() => api("activity", {}));
  assert.equal(activity.rows[0].agent, "Atlas");
  const room = await page.evaluate(async (task) =>
    api("room", { action: "list", workspace: session.workspace, project: 0, task }), task);
  assert.equal(room.messages[0].agent, "Atlas");
  if (process.env.AGENT_SHOT) await page.screenshot({ path: process.env.AGENT_SHOT + "-task.png" });
  const audit = await page.evaluate(() => api("audit", { actor: "", category: "messages", before: null }));
  assert.equal(audit.items[0].agent, "Atlas");

  // A person asks for help from the task. The owner and reviewer stay as they were.
  await page.getByLabel("Ask an agent").selectOption({ label: "Atlas" });
  await page.getByText("Working on this").waitFor();
  await synced(page);
  await page.click('[data-a="section:Chat"]');
  const mention = page.locator("select.mention").first();
  await mention.waitFor();
  assert.match(await mention.innerText(), /Atlas · @atlas/);
  assert.doesNotMatch(await mention.innerText(), /Reader/);
  await page.evaluate(async (task) => api("room", { action: "send", workspace: session.workspace,
    project: 0, task, request: crypto.randomUUID(), body: "@atlas any news?" }), task);
  if (process.env.AGENT_SHOT) await page.screenshot({ path: process.env.AGENT_SHOT + "-asked.png" });
  const read = (await converse(host, atlas, [["get_inbox"], ["get_task", { task }]])).results;
  const { items } = read[0].structuredContent;
  assert.deepEqual(items.map((item) => item.reason), ["assigned", "mentioned"]);
  assert.equal(items[0].from, "Sam Lee");
  assert.deepEqual(read[1].structuredContent.requested, ["work"]);
  assert.equal(read[1].structuredContent.owner, null);
  const cleared = (await converse(host, atlas, [
    ["acknowledge_inbox", { items: items.map((item) => item.id) }], ["get_inbox"],
  ])).results;
  assert.equal(cleared[0].structuredContent.acknowledged, 2);
  assert.deepEqual(cleared[1].structuredContent.items, []);
  // The agent gets a comment it missed once, in the text its model reads.
  await page.evaluate(async (task) => api("room", { action: "send", workspace: session.workspace,
    project: 0, task, request: crypto.randomUUID(), body: "Use the new price" }), task);
  const late = { request: crypto.randomUUID(), task, body: "Finished" };
  const [stale, sent] = (await converse(host, atlas, [["add_comment", late], ["add_comment", late]])).results;
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.error.code, "newer_comments");
  assert.match(stale.content[0].text, /Use the new price/);
  assert(Number.isInteger(sent.structuredContent.comment));
  // Chat folds Properties away at this width. They are one click back.
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await page.getByRole("button", { name: "Stop asking Atlas" }).click();
  await page.getByText("Working on this").waitFor({ state: "detached" });

  // Revoking ends access at once. The name stays on past work.
  await page.goto(host.url + "/#settings/multi-user");
  await page.locator('[data-form="issueToken"] ~ .wrap', { hasText: "Atlas" })
    .getByRole("button", { name: "Revoke token" }).click();
  await page.getByText("Atlas · Launch").waitFor({ state: "detached" });
  const row = page.locator("[data-agent]", { hasText: "Atlas" });
  await row.getByText("No active token").waitFor();
  assert.match(await row.innerText(), /@atlas · Sam Lee/);
  assert.match((await converse(host, atlas, [])).problem, /expired or revoked/);
  assert.equal((await page.evaluate(() => api("activity", {}))).rows[0].agent, "Atlas");

  // Removing an agent ends every token it has.
  const last = page.locator("[data-agent]", { hasText: "Reader" });
  if (process.env.AGENT_SHOT) await page.locator("[data-agent]").first().locator("..").screenshot({ path: process.env.AGENT_SHOT + "-list.png" });
  await last.getByRole("button", { name: "Remove agent" }).click();
  await last.waitFor({ state: "detached" });
  await page.getByText("Reader · Private").waitFor({ state: "detached" });
  assert.match((await converse(host, reader, [])).problem, /expired or revoked/);
});
