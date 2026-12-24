import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { storage } from "../store.js";
import { reviewEvidence } from "../public/review.js";
import { start, launch, credentials } from "./support.js";

test("Compare task, reviewer, workspace and token authority without editing access", async (t) => {
  const { workspaceActionAllowed } = await import("../public/access.js");
  const shared = ["invite", "revoke", "issueToken", "revokeToken"];
  const ownerOnly = ["role", "remove", "resetMember"];
  for (const role of ["owner", "admin", "member", "reviewer", "viewer", "removed", "agent"]) {
    const allowed = [...shared, ...ownerOnly, "*", "unknown", "agent/launch"].filter(
      action => workspaceActionAllowed(role, action)
    );
    assert.deepEqual(allowed, role === "owner" ? [...shared, ...ownerOnly] : role === "admin" ? shared : []);
  }
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const user = (a) => db.session(a.key);
  async function add(username, name, role) {
    const { code } = db.admin(user(owner), "invite", { label: name });
    const a = await db.auth("join", { ...credentials, username, name, code });
    if (role) db.admin(user(owner), "role", { id: a.actor, role });
    return a;
  }
  const member = await add("writer", "Jon Bell");
  const reviewer = await add("reviewer", "Eli Park", "reviewer");
  const admin = await add("admin1", "Maya Chen", "admin");
  const viewer = await add("reader", "Robin Lake", "viewer");
  const actors = [owner, member, reviewer, admin, viewer];
  const state = () => db.read(user(owner));
  function save(actor, edit) {
    const u = user(actor);
    const s = db.read(u);
    const data = { ...s.shared, ...s.prefs };
    edit(data, data.tasks?.[0], u.slot);
    return db.write(u, {
      revision: s.revision,
      version: s.version,
      name: u.name,
      data,
    });
  }
  save(owner, (d) =>
    Object.assign(d, {
      projects: ["Field guide"],
      types: ["Writing"],
      tasks: [
        {
          id: 1,
          p: 0,
          s: 2,
          date: "",
          minutes: 0,
          owner: 1,
          reviewer: 2,
          type: 0,
          bin: "",
          title: "Review the release notes",
          events: [],
          checks: [],
          output: "Draft one",
        },
      ],
      messages: [],
      templates: [],
      actions: [],
      sops: [],
    }),
  );
  save(owner, (_, task) => (task.gate = { approval: true, proof: 0 }));
  const browser = await launch();
  t.after(() => browser.close());
  const before = state();
  const matrix = {
    complete: ["Review required", "Review required", "Denied", "Review required", "Denied", "Denied"],
    approve: ["Denied", "Denied", "Allowed", "Denied", "Denied", "Denied"],
    invite: ["Allowed", "Denied", "Denied", "Allowed", "Denied", "Denied"],
    role: ["Allowed", "Denied", "Denied", "Denied", "Denied", "Denied"],
    issueToken: ["Allowed", "Denied", "Denied", "Allowed", "Denied", "Denied"],
    summary: ["Denied", "Denied", "Denied", "Denied", "Denied", "Allowed"],
  };
  for (const [slot, account] of before.accounts.entries()) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(host.url + "/#settings/multi-user");
    await page.fill("[name=username]", account.username);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    const open = async () => {
      await page.goto(host.url + "/#settings/multi-user");
      const summary = page.locator(".policy-preview summary");
      await summary.waitFor();
      if (!(await summary.evaluate(el => el.parentElement.open))) await summary.press("Enter");
    };
    await open();
    assert.deepEqual(await page.locator("[data-operation] option").evaluateAll(opts => opts.map(o => o.value)), Object.keys(matrix));
    for (const [key, outcomes] of Object.entries(matrix)) {
      await page.selectOption("[data-operation]", key);
      const scoped = ["complete", "approve"].includes(key);
      const policy = page.locator("vk-policy");
      assert.match(await policy.innerText(), scoped ? /Field guide · VK-1[\s\S]*Eligible reviewer · Eli Park · @reviewer/ : /Current workspace/);
      assert.match(await policy.innerText(), /Preview only/);
      for (const [i, expected] of outcomes.entries()) {
        const id = i === 5 ? "agent" : String(i);
        await page.selectOption("[data-actor]", id);
        const result = policy.locator('[data-verdict="' + id + '"]');
        assert.ok((await result.locator("b").innerText()).endsWith(" · " + expected), key + " " + id);
        const source = i === 5 || key === "summary" ? "Agent token scope"
          : key === "complete" && expected === "Review required" ? "Independent approval"
          : key === "approve" && i !== 4 ? "Reviewer assignment" : "Workspace roles";
        assert.equal(await result.locator("small").innerText(), source);
        assert.ok(await result.locator("p").innerText());
      }
      if (!scoped && key !== "summary") {
        const link = policy.locator('[data-a="policySettings:' + key + '"]');
        assert.equal(await link.count(), Number(outcomes[slot] === "Allowed"));
        if (await link.count()) {
          await link.press("Enter");
          const selector = key === "issueToken" ? '[data-form=issueToken] input' : '[data-a=invite]';
          await page.waitForSelector(selector + ":focus");
          await open();
        }
      }
    }
    assert.deepEqual(state().shared, before.shared);
    assert.deepEqual(state().accounts, before.accounts);
    await page.close();
  }
  for (const [name, slot, width] of [
    ["admin1", 3, 1440],
    ["reviewer", 2, 320],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme: width === 320 ? "dark" : "light",
    });
    page.setDefaultTimeout(5000);
    await page.goto(host.url);
    await page.fill("[name=username]", name);
    await page.fill("[name=password]", credentials.password);
    await page.click(".gate .primary");
    await page.waitForSelector("header");
    if (width === 320)
      await page.evaluate(() => {
        db.dark = true;
        db.systemTheme = false;
        render();
      });
    if (width === 320) await page.click('[data-a="menu"]');
    await page.click('[data-a="go:settings"]');
    await page.getByRole("button", { name: "People", exact: true }).click();
    await page.waitForSelector(".policy-preview summary");
    await page.goto(host.url + "/#settings/multi-user");
    await page.press(".policy-preview summary", "Enter");
    const action = (a) => page.selectOption("[data-operation]", a);
    const compare = (slot) => page.selectOption("[data-actor]", String(slot));
    const verdict = (i) => page.innerText('[data-verdict="' + i + '"] b');
    await action("summary");
    assert.match(await verdict("agent"), /Allowed/);
    await action("issueToken");
    assert.match(await verdict("agent"), /Denied/);
    assert.match(await verdict(slot), slot === 3 ? /Allowed/ : /Denied/);
    assert.equal(
      await page.locator('[data-a="policySettings:issueToken"]').count(),
      Number(slot === 3),
    );
    await compare(1);
    assert.match(await verdict(1), /Denied/);
    await action("role");
    assert.match(await verdict(slot), /Denied/);
    await compare(0);
    assert.match(await verdict(0), /Allowed/);
    await action("complete");
    assert.match(await verdict(0), /Review required/);
    assert.match(await page.innerText("vk-policy"), /Independent approval/);
    await action("approve");
    await compare(slot === 3 ? 2 : 1);
    assert.match(await verdict(2), /Allowed/);
    assert.match(await verdict(slot === 3 ? 3 : 1), /Denied/);
    assert.match(
      await page.innerText("vk-policy"),
      /Eligible reviewer · Eli Park · @reviewer/,
    );
    await page.evaluate(
      await readFile("node_modules/axe-core/axe.min.js", "utf8"),
    );
    assert.deepEqual(
      await page.evaluate(async () =>
        (
          await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
            },
          })
        ).violations.map((v) => [v.id, v.nodes[0].target]),
      ),
      [],
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (process.env.POLICY_DIR) {
      await mkdir(process.env.POLICY_DIR, { recursive: true });
      await page.locator("vk-policy").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(process.env.POLICY_DIR, width + ".png"),
      });
    }
    assert.deepEqual(state(), before);
    if (slot === 3) {
      await action("issueToken");
      await page.press('[data-a="policySettings:issueToken"]', "Enter");
      assert.equal(
        await page.evaluate(() => document.activeElement.name),
        "label",
      );
    } else {
      await page.focus("[data-actor]");
      db.admin(user(owner), "role", { id: member.actor, role: "admin" });
      await page.waitForSelector('[data-verdict="1"] b:text("Admin")');
      assert.equal(await page.inputValue("[data-operation]"), "approve");
      assert.equal(
        await page.evaluate(() =>
          document.activeElement.hasAttribute("data-actor"),
        ),
        true,
      );
      db.admin(user(owner), "role", { id: member.actor, role: "member" });
      await page.waitForSelector('[data-verdict="1"] b:text("Member")');
      await page.press('vk-policy [data-a="open:1"]', "Enter");
      await page.waitForSelector("article h1");
    }
    await page.close();
  }
  assert.deepEqual(state().shared, before.shared);
  assert.deepEqual(state().accounts, before.accounts);
  for (const actor of [member, reviewer, admin]) {
    assert.throws(
      () => db.admin(user(actor), "role", { id: member.actor, role: "admin" }),
      /Owner access/,
    );
  }
  for (const actor of [member, reviewer])
    assert.throws(
      () =>
        db.admin(user(actor), "issueToken", {
          revision: state().revision,
          label: "Counts",
        }),
      /Owner access/,
    );
  const { code } = db.admin(user(admin), "issueToken", {
    revision: state().revision,
    label: "Counts",
  });
  const agent = (path, method) =>
    fetch(host.url + "/api/" + path, {
      method,
      headers: { authorization: "Bearer " + code },
    });
  assert.equal((await agent("agent/summary", "GET")).status, 200);
  assert.equal((await agent("issueToken", "POST")).status, 403);
  assert.throws(
    () => save(owner, (_, task) => (task.s = 3)),
    /decision|approval|review/i,
  );
  function approve(_, task, slot) {
    task.events.push([
      slot,
      "Approved",
      "today",
      "decision",
      reviewEvidence(task),
    ]);
    task.s = 3;
    task.decision = "Approved";
  }
  for (const actor of [member, admin])
    assert.throws(() => save(actor, approve), /reviewer/i);
  for (const [i, account] of actors.entries()) {
    const outcome = (key, perform) => {
      if (matrix[key][i] === "Allowed") return perform();
      assert.throws(perform, error => [400, 403, 409].includes(error.status), key + " " + i);
    };
    const principal = user(account);
    const counts = await fetch(host.url + "/api/agent/summary", {
      headers: { cookie: "vk7=" + account.key },
    });
    assert.equal(counts.status, 401);
    outcome("complete", () => save(account, (_, task) => (task.s = 3)));
    outcome("invite", () => db.admin(principal, "invite", { label: "Reviewer " + i }));
    outcome("issueToken", () => db.admin(principal, "issueToken", {
      label: "Check " + i, revision: state().revision,
    }));
    outcome("role", () => db.admin(principal, "role", { id: viewer.actor, role: "member" }));
    if (i === 0) db.admin(principal, "role", {id: viewer.actor, role:"viewer"});
    if (account !== reviewer) outcome("approve", () => save(account, approve));
  }
  for (const path of ["save", "invite", "role", "issueToken"])
    assert.equal((await agent(path, "POST")).status, 403);
  assert.equal(state().shared.tasks[0].s, 2);
  save(reviewer, approve);
  assert.equal(state().shared.tasks[0].s, 3);
});
