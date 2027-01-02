import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { credentials, joinAsEli, launch, saveKey, start, synced, watchPage } from "./support.js";

test("A recovery key is saved and checked before anyone continues", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  watchPage(t, page);
  const logged = [], visited = [];
  page.on("console", (message) => logged.push(message.text()));
  page.on("request", (request) => visited.push(request.url()));
  const box = page.locator("[data-save-key]");
  const fill = async (fields) => {
    for (const [name, value] of Object.entries(fields)) await page.fill(`[name=${name}]`, value);
    await page.click(".gate .primary");
    await box.locator("code").waitFor();
  };
  await page.goto(host.url);
  await fill({ ...credentials, confirm: credentials.password });
  const key = await box.locator("code").innerText();
  if (process.env.KEY_SHOT) await page.screenshot({ path: process.env.KEY_SHOT + "-show.png" });

  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => (window.copied = text) } }));
  await box.getByRole("button", { name: "Copy key" }).click();
  await box.getByText("Key copied.").waitFor();
  assert.equal(await page.evaluate(() => window.copied), key);
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error("denied"); }; });
  await box.getByRole("button", { name: "Copy key" }).click();
  await box.getByText(/Couldn’t copy/).waitFor();
  assert.equal(await page.evaluate(() => String(getSelection())), key);

  const [download] = await Promise.all([page.waitForEvent("download"), box.getByRole("button", { name: "Download key" }).click()]);
  assert.match(download.suggestedFilename(), /^veritas-recovery-key-samlee-127\.0\.0\.1-\d+\.txt$/);
  const file = await readFile(await download.path(), "utf8");
  for (const text of [key, host.url, "samlee"]) assert(file.includes(text), text);

  // A wrong ending stops here. The key can be shown again.
  const confirm = async (text) => {
    await page.fill("[name=ending]", text);
    await box.locator(".primary").click();
  };
  await box.getByRole("button", { name: "I saved my key" }).click();
  assert(!(await page.innerText("body")).includes(key));
  if (process.env.KEY_SHOT) await page.screenshot({ path: process.env.KEY_SHOT + "-check.png" });
  await confirm(key.slice(0, 4));
  await box.getByText(/That doesn’t match/).waitFor();
  await box.getByRole("button", { name: "Show my key again" }).click();
  assert.equal(await box.locator("code").innerText(), key);
  const kept = () => page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href, await indexedDB.databases()]));
  assert(!(await kept()).includes(key));
  await box.getByRole("button", { name: "I saved my key" }).click();
  await confirm(key.slice(-4));
  await page.waitForSelector("header");
  await synced(page);
  assert(!(await kept()).includes(key));

  // The same page follows joining, an owner's reset for a member, and a password reset.
  await page.evaluate(() => go("settings", 2));
  await page.click("[data-a=invite]");
  await page.fill("[name=title]", "Eli Park");
  await page.click(".screen .primary");
  const code = await page.innerText(".screen code");
  await page.evaluate(() => action("close"));
  const eli = await (await browser.newContext()).newPage();
  await joinAsEli(eli, host.url, code);
  await page.evaluate(() => syncWorkspace());
  await page.locator('[data-a="resetMember:1"]').click();
  await page.click(".screen .primary");
  await box.getByText(/Give this key privately to @elipark/).waitFor();
  const memberKey = await saveKey(page);
  await box.waitFor({ state: "detached" });
  const reset = await (await browser.newContext()).newPage();
  await reset.goto(host.url);
  await reset.click("[data-mode=recover]");
  for (const [name, value] of Object.entries({ code: memberKey, username: "elipark", password: "a new test phrase 9", confirm: "a new test phrase 9" }))
    await reset.fill(`[name=${name}]`, value);
  await reset.click(".gate .primary");
  await reset.getByText(/Your earlier key no longer works/).waitFor();
  assert.notEqual(await saveKey(reset), memberKey);
  await reset.waitForSelector("header");
  for (const value of [key, memberKey])
    assert([...logged, ...visited].every((text) => !text.includes(value)));
});
