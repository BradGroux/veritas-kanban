import test from "node:test";
import assert from "node:assert/strict";
import { launch, signup, start, synced, watchPage } from "./support.js";

async function open(t, personal) {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  watchPage(t, page);
  if (personal) {
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
  } else await signup(page, host.url);
  const query = page.locator("[name=query]");
  const find = async (text) => {
    if (!(await query.count())) await page.keyboard.press("Control+k");
    await query.fill(text);
    return page.locator("#hits button").evaluateAll((all) => all.map((b) => b.dataset.a));
  };
  return { page, find };
}

test("Everyday words lead to the right place in a team workspace", async (t) => {
  const { page, find } = await open(t, false);
  for (const [words, action] of [
    [["invite", "inviting", "add person", "add people", "add a teammate"], "directory:multi-user"],
    [["sign out", "log out", "logout"], "logout"],
    [["change password", "passwords"], "directory:access"],
    [["export", "exporting", "restore", "restoring a backup", "backups"], "directory:maintenance"],
    [["dark mode", "themes"], "theme"],
    [["change photo", "avatars"], "directory:profile"],
    [["adding tasks", "create a task"], "new"],
  ])
    for (const word of words)
      assert.ok((await find(word.replace(" a ", " "))).includes(action), `${word}: ${await find(word)}`);

  // Exact words come before other forms of them.
  await page.evaluate(() => {
    const task = (id, title) => ({ id, title, desc: "", type: 0, p: 0, s: 0, owner: 0, reviewer: -1, bin: "", date: "", minutes: 0, checks: [], events: [], output: "" });
    db.tasks.push(task(1, "Planned menu"), task(2, "Planning day"));
    commit();
  });
  await synced(page);
  assert.deepEqual((await find("planning")).filter((a) => a.startsWith("open:")), ["open:2", "open:1"]);
});

test("Search offers a next step when nothing matches", async (t) => {
  const { page, find } = await open(t, true);
  const next = page.locator(".search-next button");
  assert.deepEqual(await find("zzxxqq"), []);
  assert.deepEqual(await next.allTextContents(), ["New task", "Help"]);
  await page.getByText("No matches", { exact: true }).waitFor();
  await page.locator('.search-next [data-a="support"]').click();
  await page.waitForFunction(() => location.hash === "#help");
  await find("help");
  assert.equal(await next.count(), 0);
  await find("zzxxqq");
  await page.locator('.search-next [data-a="new"]').click();
  await page.waitForSelector('form[data-form^="create:"]');
});

test("Search leaves out what the board or the person can't use", async (t) => {
  const { page, find } = await open(t, true);
  assert.ok(!(await find("sign out")).includes("logout"));
  for (const word of ["invite", "API tokens", "members"])
    assert.ok(!(await find(word)).includes("directory:multi-user"), word);

  const team = await open(t, false);
  await team.page.evaluate(() => {
    // Another person's account on the same page, with read-only access.
    db.accounts[me] = { ...db.accounts[me], role: "viewer" };
  });
  for (const word of ["new invitation", "create token"])
    assert.deepEqual((await team.find(word)).filter((a) => a.startsWith("directory")), [], word);
  assert.ok(!(await team.find("new task")).includes("new"));
  await team.find("zzxxqq");
  assert.deepEqual(await team.page.locator(".search-next button").allTextContents(), ["Help"]);
});
