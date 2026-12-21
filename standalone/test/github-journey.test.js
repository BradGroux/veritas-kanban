import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { start, launch, signup, synced, credentials } from "./support.js";

test("Verify GitHub repository identity and review the import with a teammate", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage(),
    peer = await browser.newPage();
  const dest = process.env.GITHUB_DEMO_DIR;
  const pause = (ms) =>
    dest ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  const click = async (p, k) => {
    await p
      .locator('[data-a="' + k + '"]:visible')
      .first()
      .click();
    await synced(p);
  };
  const submit = async (p) => {
    await p.click(".screen button.primary");
    await synced(p);
  };
  await signup(owner, server.url);
  await click(owner, "go:settings");
  await click(owner, "tab:2");
  await click(owner, "invite");
  await owner.fill(".screen [name=title]", "Eli Park");
  await submit(owner);
  const code = await owner.innerText(".screen code");
  await peer.goto(server.url);
  await peer.click("[data-mode=join]");
  for (const [k, v] of Object.entries({
    code,
    name: "Eli Park",
    username: "elipark",
    password: credentials.password,
    confirm: credentials.password,
  }))
    await peer.fill("[name=" + k + "]", v);
  await peer.click(".primary");
  await peer.click("text=I saved my key");
  await peer.waitForSelector("header");
  async function session(account) {
    const viewport = { width: 1280, height: 900 };
    const p = await browser.newPage({
      storageState: await account.context().storageState(),
      viewport,
      recordVideo: dest ? { dir: dest, size: viewport } : undefined,
    });
    p.setDefaultTimeout(5000);
    await p.goto(server.url);
    await p.waitForSelector("header");
    await synced(p);
    return p;
  }
  async function finish(p, name) {
    await pause(1900);
    await p.context().close();
    if (dest) await p.video().saveAs(join(dest, name + ".webm"));
  }
  const user = await session(owner);
  const issues = [
    {
      number: 42,
      repository: "shop/api",
      title: "Add pagination to the orders API",
    },
    { number: 42, repository: "shop/web", title: "Load more orders on scroll" },
  ];
  async function preview() {
    await user.keyboard.press("Alt+p");
    await user.click(".import-start");
    await user.selectOption(".issue-import [name=format]", "github");
    await user.fill(".issue-import textarea", JSON.stringify(issues, null, 1));
    await pause(1200);
    await user.click("#preview-import");
    await pause(1700);
    return user.innerText("#summary");
  }
  assert.equal(await preview(), "2 new · 0 duplicate · 0 invalid");
  await user.click("#apply-import");
  await user.locator("#cancel-import").filter({ hasText: "Done" }).click();
  await user.reload();
  await user.waitForSelector("header");
  await synced(user);
  assert.equal(await preview(), "0 new · 2 duplicate · 0 invalid");
  await user.click("#cancel-import");
  assert.deepEqual(
    await user.evaluate(() =>
      db.tasks.map((t) => [t.importRef.repo, t.importRef.externalId, t.title]),
    ),
    issues.map((i) => [i.repository, String(i.number), i.title]),
  );
  await click(user, "pr:0");
  await pause(1500);
  await click(user, "go:library");
  await click(user, "tab:1");
  await pause(900);
  await click(user, "startSop:0");
  await user.fill(
    ".screen [name=title]",
    "Keep GitHub issues distinct across repositories",
  );
  await user.fill(
    ".screen [name=description]",
    "Import shop/api#42 and shop/web#42 together. Repeating the import must leave exactly two tasks.",
  );
  while ((await user.locator(".step-value").count()) > 1)
    await user.locator(".step-remove").last().click();
  await user
    .locator(".step-value")
    .first()
    .fill(
      "Import issue #42 from both repositories\nReload and verify both titles\nRepeat the import and check for duplicates",
    );
  await user.selectOption("[name=reviewBy]", "1");
  await pause(2100);
  await submit(user);
  await click(user, "output");
  const result =
    "public/imports.js checks the repository and issue number within each project. Both titles survived reload. The second preview found two duplicates and zero new tasks.";
  await user.fill(".screen textarea", result);
  await pause(2200);
  await submit(user);
  for (let i = 0; i < 3; i++) {
    await user.locator('[data-change="check:' + i + '"]').press("Space");
    await synced(user);
    await pause(450);
  }
  await click(user, "review");
  assert.equal(await user.evaluate(() => task().s), 2);
  await finish(user, "developer");
  const reviewer = await session(peer);
  await click(reviewer, "go:mine");
  await click(reviewer, "tab:1");
  await pause(1200);
  await click(reviewer, "open:3");
  await reviewer.getByText(result, { exact: true }).first().waitFor();
  await pause(2400);
  await click(reviewer, "approve");
  await reviewer.fill(
    ".screen textarea",
    "Verified both #42 tasks and the repeat import. Ready to ship.",
  );
  await pause(1700);
  await submit(reviewer);
  assert.equal(await reviewer.evaluate(() => task().decision), "Approved");
  await finish(reviewer, "reviewer");
});
