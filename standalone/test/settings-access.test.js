import test from "node:test";
import { localOnly } from "./owner-actions.js";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  backupWorkspace,
  restoreWorkspace,
  storage,
  digest,
} from "../store.js";
import {
  legacyRoomReads,
  launch,
  start,
  signup,
  synced,
  credentials,
} from "./support.js";
import { DatabaseSync } from "node:sqlite";

const status = (page, action, body = {}) =>
  page.evaluate(
    async ([action, body]) => {
      try {
        await api(action, body);
        return 200;
      } catch (e) {
        return e.status;
      }
    },
    [action, body],
  );
async function shot(page, file) {
  const dir = process.env.SETTINGS_ACCESS_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, file + ".png"), fullPage: true });
}
test("Settings permissions across five roles, an agent, active demotion and stale writes", async (t) => {
  const host = await start({ VERITAS_MODEL_URL: "http://127.0.0.1:1/" });
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage({ colorScheme: "light" });
  const user = await browser.newPage({
    colorScheme: "dark",
    viewport: { width: 390, height: 844 },
  });
  user.setDefaultTimeout(7500);
  const errors = [];
  for (const p of [owner, user])
    p.on("pageerror", (e) => errors.push(e.message));
  await signup(owner, host.url);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Teammate" })).code,
  );
  await user.goto(host.url);
  await user.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    ...credentials,
    name: "Eli Park",
    username: "elipark",
    confirm: credentials.password,
    code,
  }))
    await user.fill("[name=" + key + "]", value);
  await user.click(".gate .primary");
  await user.click("text=I saved my key");
  await user.waitForSelector("header");
  await synced(user);
  await user.evaluate(() => {
    db.dark = true;
    db.systemTheme = false;
    commit();
  });
  await synced(user);
  const id = await user.evaluate(() => db.accounts[me].id);
  const change = async (role) => {
    await owner.evaluate(([id, role]) => api("role", { id, role }), [id, role]);
    await user.waitForFunction(
      (role) => typeof db !== "undefined" && db.accounts[me].role === role,
      role,
    );
  };
  await owner.reload();
  await owner.waitForSelector("header");
  await owner.goto(host.url + "/#settings/general");
  await owner.waitForSelector("[name=engine]");
  await shot(owner, "owner");
  const stale = await owner.evaluate(() => ({
    version: session.version,
    revision: session.revision,
    engine: "",
  }));
  await owner.selectOption("[name=engine]", "Veritas");
  await owner.focus("[data-form=defaultAgent] button");
  await owner.keyboard.press("Enter");
  await owner.waitForFunction(() => db.defaultAgent === "Veritas");
  assert.equal(await status(owner, "defaultAgent", stale), 409);
  await owner.click("header .chat-launch");
  assert.equal(await owner.inputValue(".agent-choice"), "Veritas");
  await owner.click('[data-a="chatClose"]');
  await owner.goto(host.url + "/#settings/multi-user");
  await owner.waitForSelector("[data-form=issueToken]");
  assert.equal(
    await status(owner, "issueToken", { revision: -1, label: "stale" }),
    409,
  );
  const issue = async (page) => {
    await page.fill("[name=label]", "Count helper");
    await page.press("[name=label]", "Enter");
    return page.innerText("dialog code");
  };
  const agent = async (key, path = "agent/summary", method = "GET") =>
    fetch(host.url + "/api/" + path, {
      method,
      headers: { authorization: "Bearer " + key },
    });
  const key = await issue(owner);
  const summary = await agent(key);
  assert.equal(summary.status, 200);
  assert.deepEqual(Object.keys(await summary.json()).sort(), [
    "agent",
    "counts",
  ]);
  for (const path of [
    "state",
    ...new Set(localOnly.map(([path]) => path)),
    "setup", "backups", "tasks", "assignments", "links", "remove", "invite", "revoke",
    "audit",
    "issueToken",
    "revokeToken",
    "role",
    "save",
  ])
    assert.equal(
      (await agent(key, path, path === "state" ? "GET" : "POST")).status,
      403,
    );
  await owner.click("dialog button");
  await owner.click('[data-a^="revokeToken:"]');
  await owner.waitForFunction(() => !session.agentTokens.length);
  assert.equal((await agent(key)).status, 401);
  await user.goto(host.url + "/#settings/multi-user");
  await user.reload();
  await user.waitForSelector("#settings-search");
  for (const role of ["member", "reviewer", "viewer", "admin"]) {
    if (role !== "member") await change(role);
    await user.waitForSelector("#settings-search");
    if (role === "viewer") {
      const legacy = await user.request.get(host.url + "/api/config");
      assert.equal(legacy.status(), 403);
      assert.deepEqual(Object.keys(await legacy.json()), ["error"]);
      await user.goto(host.url + "/#settings/general");
      await user.selectOption("[data-change=productMode]", "advanced");
      await synced(user);
      await user.reload();
      assert.equal(
        await user.inputValue("[data-change=productMode]"),
        "advanced",
      );
      assert.equal(await user.evaluate(() => db.accounts[me].role), "viewer");
      assert.equal(await owner.evaluate(() => db.productMode), undefined);
      await user.goto(host.url + "/#settings/multi-user/multi-user-api-access");
      await user.waitForSelector("#settings-search:focus");
      assert.equal(await user.locator("[data-form=issueToken]").count(), 0);
    }
    const admin = role === "admin";
    assert.ok((await user.innerText("body")).includes(admin ? "Can edit" : "View only"));
    await user.goto(host.url + "/#settings/agents");
    await user.waitForSelector("#settings-search");
    assert.match(await user.innerText("body"), /unavailable/i);
    assert.equal(await user.locator(".agent-choice").count(), 0);
    await user.goto(host.url + "/#settings/multi-user");
    await user.waitForSelector("#settings-search");
    assert.equal(await user.locator("[data-form=issueToken]").count(), +admin);
    assert.equal(await user.evaluate(() => !!session.agentTokens), admin);
    assert.equal(await status(user, "audit"), admin ? 200 : 403);
    for (const label of [
      "Add member",
      "New invitation",
      "Create token",
      "Audit log",
    ])
      assert.equal(
        await user.evaluate((q) => matchingSettings(q).length, label),
        +admin,
        label,
      );
    for (const label of ["Check Tailscale", "Check Pi", "Remove access"])
      assert.equal(
        await user.evaluate((q) => matchingSettings(q).length, label),
        0,
        label,
      );
    assert.equal(
      await user.evaluate(() => matchingSettings("API tokens").length),
      +admin,
    );
    assert.equal(
      await user.evaluate(() => matchingSettings("Default agent").length),
      0,
    );
    assert.equal(
      await user.evaluate(() => settingsAccess("multi-user")),
      admin ? "Can edit" : "View only",
    );
    for (const [path, body] of localOnly)
      assert.equal(await status(user, path, body), 403, role + " " + path);
    for (const action of ["backups", "remove"])
      assert.equal(await status(user, action), 403, role + " " + action);
    if (!admin)
      for (const action of ["issueToken", "revokeToken", "invite", "revoke"])
        assert.equal(await status(user, action), 403);
    assert.equal(await status(user, "role", { id, role: "admin" }), 403);
    const forged = await user.evaluate(() => ({
      name: db.people[me],
      revision: session.revision,
      version: session.version,
      data: { ...db, defaultAgent: "Veritas" },
    }));
    assert.equal(await status(user, "save", forged), 403);
    assert.equal(
      await user.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await user
      .locator(".access-notice button")
      .click({ timeout: 350 })
      .catch(() => {});
  }
  assert(await user.evaluate(() => document.body.classList.contains("dark")));
  await shot(user, "admin-phone");
  const old = await user.evaluate(() => ({
    revision: session.revision,
    label: "Stale grant",
  }));
  const active = await issue(user);
  assert.equal((await agent(active)).status, 200);
  await change("viewer");
  await user.waitForSelector(".access-notice");
  assert.match(await user.innerText(".access-notice"), /workspace owner/);
  assert.equal(
    await user.locator("dialog code,[data-form=issueToken]").count(),
    0,
  );
  assert.equal(
    await user.evaluate(() => !!session.agentTokens || db.invites.length > 0),
    false,
  );
  assert.equal(await status(user, "issueToken", old), 403);
  assert.equal((await agent(active)).status, 401);
  await shot(user, "demoted-phone");
  await change("admin");
  assert.equal((await agent(active)).status, 401);
  assert.equal(await status(user, "issueToken", old), 409);
  // Keep a filtered audit open across a real workspace change, then revoke access.
  await user.evaluate(async () => {
    for (let i = 0; i < 26; i++)
      await api("room", {
        workspace: session.workspace,
        action: "send",
        request: crypto.randomUUID(),
        project: -1,
        task: null,
        body: "Fixture " + i,
      });
  });
  await user.goto(host.url + "/#settings/security");
  const audit = user.locator("vk-audit-log");
  await audit.locator("summary").press("Enter");
  await audit.locator("[name=category]").selectOption("access");
  await audit.locator("[name=actor]").selectOption(id);
  await audit.getByText("Issued agent token").first().waitFor();
  await audit.locator("[name=category]").selectOption("messages");
  await audit.getByText("25 events shown").waitFor();
  await audit.getByText("Older events").press("Enter");
  await audit.getByText("26 events shown").waitFor();
  await audit.getByText("Refresh log").focus();
  const revision = await user.evaluate(() => session.revision);
  await owner.waitForFunction((r) => session.revision === r, revision);
  await owner.click("header [data-a=new]");
  await owner.fill(".screen [name=title]", "Concurrent update");
  await owner.click(".screen .primary");
  await synced(owner);
  await user.waitForFunction((r) => session.revision > r, revision);
  assert.equal(await audit.locator("details").evaluate((e) => e.open), true);
  assert.equal(await audit.locator("[name=category]").inputValue(), "messages");
  assert.equal(await audit.locator("[name=actor]").inputValue(), id);
  assert.equal(
    await user.evaluate(() => document.activeElement.textContent),
    "Refresh log",
  );
  assert.equal(await audit.locator("li").count(), 26);
  await shot(user, "audit-open");
  await change("reviewer");
  await user.waitForSelector(".access-notice");
  assert.equal(await user.locator("vk-audit-log").count(), 0);
  await shot(user, "audit-revoked");
  assert.equal(await status(user, "audit"), 403);
  assert.equal(
    await user.evaluate(() => matchingSettings("Audit log").length),
    0,
  );
  assert.deepEqual(errors, []);
});
test("Version four migration preserves preferences and excludes agent credentials from recovery", async (t) => {
  const host = await start();
  t.after(() => host.close());
  await host.stop();
  let now = Date.now();
  let db = storage(host.dir, () => now);
  const actor = await db.auth("setup", credentials);
  const before = db.read(db.session(actor.key)).prefs;
  db.close();
  const sql = new DatabaseSync(join(host.dir, "veritas.sqlite"));
  legacyRoomReads(sql);
  sql.exec(
    "DROP INDEX journal_time; ALTER TABLE journal DROP COLUMN origin; DROP TRIGGER invalidate_agent_tokens; DROP TABLE agent_tokens; PRAGMA user_version=4",
  );
  sql.close();
  db = storage(host.dir, () => now);
  t.after(() => db.close());
  const u = db.session(actor.key);
  assert.deepEqual(db.read(u).prefs, before);
  const { code } = db.admin(u, "issueToken", {
    label: "Reports",
    revision: db.read(u).revision,
  });
  assert.ok(db.agentSummary(code).agent);
  const path = join(host.dir, "backup.json");
  backupWorkspace(host.dir, path);
  const copy = await readFile(path, "utf8");
  assert(!copy.includes(code) && !copy.includes(digest(code)));
  const dest = join(host.dir, "recovered");
  restoreWorkspace(path, dest);
  const recovered = storage(dest);
  t.after(() => recovered.close());
  assert.throws(() => recovered.agentSummary(code), { status: 401 });
  now += 31 * 86400000;
  assert.throws(() => db.agentSummary(code), { status: 401 });
});
