import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewEvidence } from "../public/review.js";
import { boardAccounts, submitLogin, start, launch, credentials } from "./support.js";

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
  const db = await boardAccounts(t, host);
  const owner = await db.auth("setup", credentials);
  async function add(username, name, role) {
    const { code } = await db.admin(owner, "invite", { label: name });
    const a = await db.auth("join", { ...credentials, username, name, code });
    if (role) await db.admin(owner, "role", { id: a.actor, role, previous: "member" });
    return a;
  }
  const member = await add("writer", "Jon Bell");
  const reviewer = await add("reviewer", "Eli Park", "reviewer");
  const admin = await add("admin1", "Maya Chen", "admin");
  const viewer = await add("reader", "Robin Lake", "viewer");
  const actors = [owner, member, reviewer, admin, viewer];
  const state = () => db.read(owner);
  async function save(actor, edit) {
    const s = await db.read(actor);
    const data = { ...s.shared, ...s.prefs };
    edit(data, data.tasks?.[0], s.slot);
    return db.write(actor, {
      workspace: s.workspace,
      revision: s.revision,
      version: s.version,
      name: s.accounts[s.slot].name,
      data,
    });
  }
  await save(owner, (d) =>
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
  await save(owner, (_, task) => (task.gate = { approval: true, proof: 0 }));
  const browser = await launch();
  t.after(() => browser.close());
  const before = await state();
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
    await submitLogin(page, account.username);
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
      const policyText = await policy.innerText();
      assert.match(policyText, scoped ? /Field guide · VK-1[\s\S]*Eligible reviewer · Eli Park · @reviewer/ : /Current workspace/);
      assert.match(policyText, /Preview only/);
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
    const after = await state();
    assert.deepEqual(after.shared, before.shared);
    assert.deepEqual(after.accounts, before.accounts);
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
    await submitLogin(page, name);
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
    assert.deepEqual(await state(), before);
    if (slot === 3) {
      await action("issueToken");
      await page.press('[data-a="policySettings:issueToken"]', "Enter");
      assert.equal(
        await page.evaluate(() => document.activeElement.name),
        "label",
      );
    } else {
      await page.focus("[data-actor]");
      await db.admin(owner, "role", { id: member.actor, role: "admin", previous: "member" });
      await page.waitForSelector('[data-verdict="1"] b:text("Admin")');
      assert.equal(await page.inputValue("[data-operation]"), "approve");
      assert.equal(
        await page.evaluate(() =>
          document.activeElement.hasAttribute("data-actor"),
        ),
        true,
      );
      await db.admin(owner, "role", { id: member.actor, role: "member", previous: "admin" });
      await page.waitForSelector('[data-verdict="1"] b:text("Member")');
      await page.press('vk-policy [data-a="open:1"]', "Enter");
      await page.waitForSelector("article h1");
    }
    await page.close();
  }
  const after = await state();
  assert.deepEqual(after.shared, before.shared);
  assert.deepEqual(after.accounts, before.accounts);
  for (const actor of [member, reviewer, admin]) {
    await assert.rejects(
      async () => db.admin(actor, "role", { id: member.actor, role: "admin", previous: "member" }),
      /Owner access/,
    );
  }
  for (const actor of [member, reviewer])
    await assert.rejects(
      async () =>
        db.admin(actor, "issueToken", {
          revision: (await state()).revision,
          label: "Counts",
        }),
      /Owner access/,
    );
  const { code } = await db.admin(admin, "issueToken", {
    revision: (await state()).revision,
    label: "Counts",
  });
  const agent = (path, method) =>
    fetch(host.url + "/api/" + path, {
      method,
      headers: { authorization: "Bearer " + code },
    });
  assert.equal((await agent("agent/summary", "GET")).status, 200);
  assert.equal((await agent("issueToken", "POST")).status, 403);
  await assert.rejects(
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
    await assert.rejects(() => save(actor, approve), /reviewer/i);
  for (const [i, account] of actors.entries()) {
    const outcome = async (key, perform) => {
      if (matrix[key][i] === "Allowed") return perform();
      await assert.rejects(async () => perform(), error => [400, 403, 409].includes(error.status), key + " " + i);
    };
    const counts = await fetch(host.url + "/api/agent/summary", {
      headers: { cookie: account.cookieName + "=" + account.key },
    });
    assert.equal(counts.status, 401);
    await outcome("complete", () => save(account, (_, task) => (task.s = 3)));
    await outcome("invite", () => db.admin(account, "invite", { label: "Reviewer " + i }));
    await outcome("issueToken", async () => db.admin(account, "issueToken", {
      label: "Check " + i, revision: (await state()).revision,
    }));
    await outcome("role", () => db.admin(account, "role", { id: viewer.actor, role: "member", previous: "viewer" }));
    if (i === 0) await db.admin(account, "role", { id: viewer.actor, role: "viewer", previous: "member" });
    if (account !== reviewer) await outcome("approve", () => save(account, approve));
  }
  for (const path of ["save", "invite", "role", "issueToken"])
    assert.equal((await agent(path, "POST")).status, 403);
  assert.equal((await state()).shared.tasks[0].s, 2);
  await save(reviewer, approve);
  assert.equal((await state()).shared.tasks[0].s, 3);
});
