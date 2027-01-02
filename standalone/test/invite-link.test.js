import test from "node:test";
import assert from "node:assert/strict";
import { credentials, joinAsEli, launch, signup, start, watchPage } from "./support.js";

const invite = async (page) => {
  await page.evaluate(() => { screens.length = 0; go("settings", 2); });
  await page.click("[data-a=invite]");
  await page.fill("[name=title]", "Eli Park");
  await page.click(".screen .primary");
  return page.locator("[name=link]").inputValue();
};

test("One link takes a new person to a filled-in join page", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await (await browser.newContext()).newPage();
  watchPage(t, owner);
  await signup(owner, host.url);
  await owner.evaluate(() => {
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => window.copied.push(text) } });
  });
  const link = await invite(owner);
  const code = await owner.innerText(".screen code");
  assert.equal(link, `${host.url}/#join=${code}`);
  await owner.getByText("This address only works on this computer.").waitFor();
  if (process.env.INVITE_SHOT) await owner.screenshot({ path: process.env.INVITE_SHOT + "-owner.png" });
  await owner.getByRole("button", { name: "Copy link" }).click();
  await owner.getByText("Link copied.").waitFor();
  await owner.getByRole("button", { name: "Copy code" }).click();
  await owner.getByText("Code copied.").waitFor();
  assert.deepEqual(await owner.evaluate(() => window.copied), [link, code]);
  // Without clipboard access, the text is selected and the page says so.
  await owner.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error("denied"); }; });
  for (const [name, text] of [["Copy link", link], ["Copy code", code]]) {
    await owner.getByRole("button", { name }).click();
    await owner.locator("[data-copied]").getByText(/Couldn’t copy/).waitFor();
    assert.equal(await owner.evaluate(() => {
      const el = document.activeElement;
      return el.name === "link" ? el.value.slice(el.selectionStart, el.selectionEnd) : "";
    }) || await owner.evaluate(() => String(getSelection())), text);
    await owner.evaluate(() => document.activeElement.blur());
  }

  const guest = await (await browser.newContext()).newPage();
  watchPage(t, guest);
  const sent = [];
  guest.on("request", (r) => r.method() === "GET" && sent.push(r.url(), r.headers().referer ?? ""));
  await guest.goto(link);
  await guest.getByRole("heading", { name: "Join workspace" }).waitFor();
  assert.equal(await guest.inputValue("[name=code]"), code);
  assert.equal(guest.url(), host.url + "/");
  assert.equal(await guest.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state])).then((s) => s.includes(code)), false);
  if (process.env.INVITE_SHOT) await guest.screenshot({ path: process.env.INVITE_SHOT + "-guest.png" });
  for (const [key, value] of Object.entries({ name: "Eli Park", username: "elipark", password: credentials.password, confirm: credentials.password }))
    await guest.fill(`[name=${key}]`, value);
  await guest.click(".gate .primary");
  await guest.click("text=I saved my key");
  await guest.waitForSelector("header");
  assert(sent.every((url) => !url.split("#")[0].includes(code)), "The code is never sent in an address.");

  // A used link says what to do, in a tab that was already on the sign-in page.
  const late = await (await browser.newContext()).newPage();
  await late.goto(host.url);
  await late.getByRole("heading", { name: "Sign in" }).waitFor();
  await late.evaluate((link) => (location.href = link), link);
  await late.getByRole("heading", { name: "Join workspace" }).waitFor();
  for (const [key, value] of Object.entries({ name: "Late", username: "late", password: credentials.password, confirm: credentials.password }))
    await late.fill(`[name=${key}]`, value);
  await late.click(".gate .primary");
  await late.getByText(/may have expired after 24 hours, been used already or been replaced/).waitFor();
  await late.getByText(/Ask the person who invited you for a new link/).waitFor();

  // Someone already signed in keeps their session.
  const next = await invite(owner);
  await guest.goto(next);
  await guest.getByRole("heading", { name: "You’re already signed in" }).waitFor();
  assert(!guest.url().includes("join="));
});

test("A code still works without a link", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await (await browser.newContext()).newPage();
  await signup(owner, host.url);
  await invite(owner);
  const code = await owner.innerText(".screen code");
  await joinAsEli(await (await browser.newContext()).newPage(), host.url, code);
});
