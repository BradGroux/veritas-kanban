import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { saveKey, start, launch, signup, synced, credentials } from "./support.js";

test("Verify GitHub repository identity and review the import with a teammate", async (t) => {
  const dest = process.env.GITHUB_DEMO_DIR;
  const native = process.env.VERITAS_TEST_NATIVE;
  const digest = async file => createHash("sha256").update(await readFile(file)).digest("hex");
  const identity = async () => ({
    executable: await digest(native || process.execPath),
    script: await digest(new URL(import.meta.url)),
    support: await digest(new URL("./support.js", import.meta.url)),
    engine: native ? "native" : "reference",
  });
  const source = dest && native && await identity();
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage(),
    peer = await browser.newPage();
  const frames = [];
  async function show(page, action) {
    if (!dest) return;
    await page.mouse.move(0, 0);
    // Keep the title, evidence and decision together without cropping Properties.
    if (action) {
      await page.locator("main .content").evaluate((section) => {
        section.scrollIntoView({ block: "start", behavior: "instant" });
        // Leave one spacing unit above the task so the next section stays below the frame.
        window.scrollBy({ top: -8, behavior: "instant" });
      });
      const button = page.locator(`[data-a="${action}"]`).first();
      assert.ok(await button.evaluate(el => {
        const { top, bottom } = el.getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      }), `Show the whole ${action} button`);
    }
    const name = String(frames.length + 1).padStart(2, "0") + ".png";
    await page.screenshot({
      path: join(dest, name),
      animations: "disabled", caret: "hide",
    });
    if (native) frames.push({ name, sha256: await digest(join(dest, name)) });
    else frames.push({ name });
  }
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
  await click(owner, "directory:multi-user");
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
  await saveKey(peer);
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
  async function preview(firstImport = false) {
    await user.keyboard.press("Alt+p");
    if (firstImport) await show(user);
    await user.click(".import-start");
    await user.selectOption(".issue-import [name=format]", "github");
    await user.fill(".issue-import textarea", "[\n" + issues.map(issue => JSON.stringify(issue)).join(",\n") + "\n]");
    await pause(1200);
    if (firstImport) await show(user);
    await user.click("#preview-import");
    await pause(1700);
    assert.equal(await user.locator(".issue-import.review-page[open]").count(), 1);
    await show(user);
    return user.innerText("#summary");
  }
  assert.equal(await preview(true), "2 new · 0 duplicate · 0 invalid");
  await user.click("#apply-import");
  const done = user.locator("#cancel-import").filter({ hasText: "Done" });
  await done.waitFor();
  await show(user);
  await done.click();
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
  await show(user);
  await click(user, "go:library");
  await click(user, "tab:1");
  await pause(900);
  await show(user);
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
  if (dest) await user.mouse.move(0, 0);
  await user
    .locator(".step-value")
    .first()
    .fill(
      "Import issue #42 from both repositories\nReload and verify both titles\nRepeat the import and check for duplicates",
    );
  await user.selectOption("[name=reviewBy]", "1");
  await pause(2100);
  await show(user);
  await submit(user);
  await click(user, "output");
  const result =
    "public/imports.js checks the repository and issue number within each project. Both titles survived reload. The second preview found two duplicates and zero new tasks.";
  await user.fill(".screen textarea", result);
  await pause(2200);
  await show(user);
  await submit(user);
  for (let i = 0; i < 3; i++) {
    await user.locator('[data-change="check:' + i + '"]').press("Space");
    await synced(user);
    await pause(450);
    await show(user, "review");
  }
  if (dest) await user.locator('[data-a="review"]').focus();
  await show(user, "review");
  await click(user, "review");
  assert.equal(await user.evaluate(() => task().s), 2);
  await show(user, "output");
  await finish(user, "developer");
  const reviewer = await session(peer);
  await click(reviewer, "go:mine");
  await click(reviewer, "tab:1");
  await pause(1200);
  await show(reviewer);
  await click(reviewer, "open:3");
  await reviewer.getByText(result, { exact: true }).first().waitFor();
  await pause(2400);
  await show(reviewer, "approve");
  await click(reviewer, "approve");
  await reviewer.fill(
    ".screen textarea",
    "Each repository kept its own issue #42. The second preview found two duplicates and no new tasks.",
  );
  await pause(1700);
  await show(reviewer);
  await submit(reviewer);
  assert.equal(await reviewer.evaluate(() => task().decision), "Approved");
  assert.deepEqual(
    await reviewer.evaluate(() =>
      Object.fromEntries(db.tasks.map((t) => [t.importRef?.repo ?? t.id, t.s])),
    ),
    { "shop/api": 0, "shop/web": 0, 3: 3 },
  );
  await show(reviewer, "reopen");
  await finish(reviewer, "reviewer");
  if (dest && native) {
    assert.equal(frames.length, 18);
    assert.deepEqual(await identity(), source);
    await writeFile(join(dest, "capture.json"),
      JSON.stringify({ source, browser: browser.version(), frames }, null, 2), { flag: "wx", mode: 0o600 });
  }
});
