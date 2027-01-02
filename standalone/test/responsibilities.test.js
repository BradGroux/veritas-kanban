import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { boardAccounts, submitLogin, start, launch, synced, credentials } from "./support.js";

async function verify(page, name) {
  await page.evaluate(
    await readFile("node_modules/axe-core/axe.min.js", "utf8"),
  );
  assert.deepEqual(
    await page.evaluate(async () =>
      (
        await axe.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        })
      ).violations.map((v) => v.id),
    ),
    [],
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.RESP_DIR) {
    await mkdir(process.env.RESP_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.RESP_DIR, name + ".png") });
  }
}
test("Team cards, compact and list follow human review, live assignment and read-only access", async (t) => {
  const server = await start({
    ...(process.env.VERITAS_TEST_NATIVE ? { VERITAS_NATIVE_LOOPBACK_CHAT: "1" } : {}),
    VERITAS_MODEL_URL: "http://127.0.0.1:1",
  });
  t.after(() => server.close());
  const db = await boardAccounts(t, server);
  const owner = await db.auth("setup", credentials);
  const invite = async label => (await db.admin(owner, "invite", { label })).code;
  const member = await db.auth("join", {
    ...credentials,
    username: "eli",
    name: "Eli Park",
    code: await invite("Eli Park"),
  });
  const sameName = await db.auth("join", {
    ...credentials,
    username: "human",
    name: "Veritas",
    code: await invite("Veritas"),
  });
  const state = await db.read(owner);
  // Save through the route that supplies the host's configured agent list.
  const seeded = await fetch(server.url + "/api/save", {
    method: "POST",
    headers: {
      origin: server.url, cookie: owner.cookieName + "=" + owner.key,
      "x-veritas-user": owner.actor, "content-type": "application/json",
    },
    body: JSON.stringify({
      workspace: state.workspace, revision: state.revision, version: state.version,
      mutation: crypto.randomUUID(),
      name: credentials.name,
      data: {
        ...state.prefs,
        projects: ["Launch"],
        types: ["Writing"],
        templates: [],
        messages: [],
        tasks: [
          "Write the release notes",
          "Prepare the FAQ",
          "Review the launch post",
          "Publish the schedule",
        ].map((title, s) => ({
          id: s + 1,
          p: 0,
          title,
          owner: 0,
          reviewer: s === 3 ? -1 : 1,
          s,
          minutes: 0,
          type: 0,
          checks: s === 0 ? [["Draft the outline", false]] : [],
          events: [],
          bin: "",
          date: "",
          ...(s === 2 ? { executor: "Veritas", watchers: [member.actor] } : {}),
        })),
      },
    }),
  });
  assert.equal(seeded.status, 200, JSON.stringify(await seeded.json()));
  const browser = await launch();
  t.after(() => browser.close());
  async function login(username, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (e) => console.error(e));
    page.setDefaultTimeout(6500);
    await page.goto(server.url);
    await submitLogin(page, username);
    await synced(page);
    await page.evaluate(() => go("project"));
    await page.waitForSelector(".card");
    return page;
  }
  const a = await login(credentials.username, 1440),
    b = await login("eli", 1200);
  const card = '.card[data-a="open:3"]';
  const ownerCard = await a.innerText(card);
  assert.match(ownerCard, /Waiting for Eli Park to review/);
  assert.match(ownerCard, /Agent · Veritas/);
  assert.match(await a.innerText(".board"), /Completed/);
  await verify(a, "desktop");
  const density = async (page) => {
    await page.click("[data-a=options]");
    await page.click("[data-a=density]");
    await synced(page);
  };
  for (const layout of ["Cards", "Compact", "List"]) {
    if (layout === "Compact") await density(a);
    if (layout === "List") await a.click('[data-a="tab:1"]');
    const target = layout === "List" ? '.task-row[data-a="open:3"]' : card;
    assert.match(await a.innerText(target), /Waiting for Eli Park to review/);
    await a.click(target);
    for (const [name, value] of [["owner", "0"], ["reviewer", "1"]]) {
      const field = a.locator("select[name=" + name + "]");
      assert.ok(await field.isEnabled());
      assert.equal(await field.inputValue(), value);
    }
    await a.evaluate(() => switchSection("Overview"));
    const watcher = a.locator('[data-change="watcher:1"]');
    assert.ok(await watcher.isEnabled());
    assert.ok(await watcher.isChecked());
    await a.evaluate(() => switchSection("Run"));
    await a.waitForSelector("vk-helpers select");
    assert.match(await a.innerText("vk-helpers"), /Task agent · Veritas/);
    if (layout === "Cards") {
      assert.match(await a.innerText('vk-helpers option[value="Veritas"]'), /Agent · Veritas/);
      assert.match(await a.innerText('vk-helpers option[value="' + sameName.actor + '"]'), /Veritas · @human/);
      await a.click("vk-helpers [data-clear]");
      await synced(a);
      await a.selectOption("vk-helpers select", "Veritas");
      await a.click("vk-helpers [data-assign]");
      await synced(a);
      assert.deepEqual(
        await a.evaluate(() => [task().owner, task().reviewer, task().executor, task().s]),
        [0, 1, "Veritas", 2],
      );
    }
    await a.evaluate(() => switchSection("Plan"));
    assert.equal(await a.locator('[data-a="approve"]:enabled').count(), 0);
    assert.match(await a.innerText("article"), /Waiting for Eli Park/);
    await a.click("[data-a=back]");
  }
  await a.click('[data-a="tab:0"]');
  await density(a);
  await b.selectOption("[name=filter]", "1");
  await synced(b);
  const reviewerCard = await b.innerText(card);
  assert.match(reviewerCard, /Needs your review/);
  assert.match(reviewerCard, /Watching/);
  await b.click("[data-a=options]");
  await b.click("[data-a=density]");
  await synced(b);
  assert.match(await b.innerText(".compact " + card), /Needs your review/);
  await b.click('[data-a="tab:1"]');
  await synced(b);
  const row = '.task-row[data-a="open:3"]';
  assert.match(await b.innerText(row), /Needs your review/);
  await b.click(row);
  await b.click("[data-a=revise]");
  await b.fill(".screen textarea", "Add a date");
  await b.click(".screen .primary");
  await synced(b);
  await a.waitForFunction(() => db.tasks[2].decision === "Changes requested");
  assert.match(await a.innerText(card), /Changes requested/);
  await a.click(card);
  const draft = "[data-form=comment] input";
  await b.fill(draft, "Add the date");
  await b.press(draft, "ArrowLeft");
  await a.selectOption("[name=reviewer]", "0");
  await synced(a);
  await b.waitForFunction(() => task().reviewer === 0);
  assert.match(await b.innerText(".responsibilities"), /Reviewer · Sam Lee/);
  assert.equal(await b.inputValue(draft), "Add the date");
  assert.equal(
    await b.evaluate(() => document.activeElement.selectionStart),
    11,
  );
  await b.click("[data-a=back]");
  assert.equal(await b.inputValue("[name=filter]"), "1");
  await db.admin(owner, "role", { id: member.actor, role: "viewer", previous: "member" });
  await b.evaluate(() => refresh());
  await b.waitForFunction(() => db.accounts[me].role === "viewer");
  assert.doesNotMatch(await b.innerText("main"), /Draft the outline/);
  await b.evaluate(() => {
    if (!isDark(db)) action("theme");
  });
  await synced(b);
  await b.setViewportSize({ width: 320, height: 900 });
  const reassignedView = await b.innerText("main");
  assert.doesNotMatch(reassignedView, /Reviewer · You/);
  assert.match(reassignedView, /Needs a reviewer/);
  await verify(b, "phone");
  await b.click(row);
  assert.ok(await b.isDisabled(draft));
  await b.click("[data-a=back]");
  // Keep the active task visible as the reviewer loses eligibility.
  for (const layout of ["List", "Compact", "Cards"]) {
    if (layout === "Compact") await b.click('[data-a="tab:0"]');
    if (layout === "Cards") await density(b);
    const target = layout === "List" ? row : card;
    const missing = (layout === "List" ? ".task-row" : ".card") + '[data-a="open:1"]';
    assert.match(await b.innerText(missing), /Needs a reviewer/);
    assert.match(await b.innerText(target), /Reviewer · Sam Lee/);
    assert.doesNotMatch(await b.innerText("main"), /Draft the outline/);
    await b.click(target);
    await b.evaluate(() => switchSection("Overview"));
    assert.ok(await b.isDisabled('[data-change="watcher:0"]'));
    for (const field of ["owner", "reviewer"])
      assert.ok(await b.isDisabled("select[name=" + field + "]"));
    await b.click("[data-a=back]");
  }
});
