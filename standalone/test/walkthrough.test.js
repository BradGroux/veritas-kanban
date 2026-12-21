import { evidence, verifyPilot } from "./pilot.js";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { webkit } from "playwright";
import assert from "node:assert/strict";
import { start, launch, signup, synced, credentials } from "./support.js";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const action = (page, key) =>
  page.locator('[data-a="' + key + '"]:visible').first();
async function click(page, key) {
  await action(page, key).click();
  await synced(page);
}
async function submit(page) {
  await page.click(".screen button.primary");
  await synced(page);
}
async function reload(page) {
  await page.reload();
  await page.waitForSelector("header");
  await synced(page);
}
const journey = "Local first use, newsletter and two-profile patch review";
test(journey, (t) => walkthrough(t, "chrome"));
if (process.env.TEST_WEBKIT)
  test(journey + " in WebKit", (t) => walkthrough(t, "webkit"));

async function walkthrough(t, engine) {
  const files = await evidence();
  const server = await start();
  t.after(() => server.close());
  const browser =
    engine === "chrome"
      ? await launch()
      : await webkit.launch({ executablePath: process.env.TEST_WEBKIT });
  t.after(() => browser.close());
  const requests = [],
    errors = [],
    steps = [];
  const root = process.env.WALKTHROUGH_DIR;
  const dir = root && engine === "webkit" ? join(root, "webkit") : root;
  if (dir) await mkdir(dir, { recursive: true });
  async function profile(origin = server.url) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
    });
    page.setDefaultTimeout(4500);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname !== "/api/agent")
        return route.continue();
      requests.push(url.origin);
      return route.abort();
    });
    return page;
  }
  const startTime = performance.now();
  async function capture(page, label) {
    const step = {
      label,
      elapsedMs: Math.round(performance.now() - startTime),
      offline: await page.evaluate(() => !navigator.onLine),
    };
    if (dir) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const image = await page.screenshot({
        fullPage: true,
        animations: "disabled",
        caret: "hide",
      });
      await writeFile(join(dir, label + ".png"), image);
      step.sha256 = createHash("sha256").update(image).digest("hex");
    }
    steps.push(step);
  }
  async function titleOnly(user) {
    await user.keyboard.press("n");
    await user.waitForSelector(".screen [name=title]:focus");
    assert.equal(await user.locator(".screen [required]").count(), 1);
    assert.equal(await user.locator(".screen .agent-choice").count(), 0);
    assert.equal(await user.inputValue(".screen [name=title]"), "");
    await user.keyboard.type("Confirm the library hours");
    await submit(user);
    assert.match(
      await user.innerText("article h1"),
      /^Confirm the library hours$/,
    );
    await click(user, "complete");
    assert.equal(await user.evaluate(() => task().s), 3);
  }
  async function setChecklist(user, text) {
    const items = user.locator(".step-value");
    while ((await items.count()) > 1)
      await user.locator(".step-remove").last().click();
    await items.first().fill(text);
  }
  async function starter(user, which) {
    await click(user, "go:library");
    await click(user, "tab:1");
    await click(user, "startSop:" + which);
    assert.equal(
      await user.locator(".screen [name=title]:focus").count(),
      1,
      "SOP starter must focus the visible task title",
    );
  }
  async function output(user, text) {
    await click(user, "output");
    await user.fill(".screen textarea", text);
    await submit(user);
  }
  async function checks(user) {
    const count = await user.locator('[data-change^="check:"]').count();
    assert.ok(count >= 3);
    for (let i = 0; i < count; i++) {
      await user.locator('[data-change="check:' + i + '"]').press("Space");
      await synced(user);
    }
    assert.equal(
      await user.locator('[data-change^="check:"]:checked').count(),
      count,
    );
  }
  const draft =
    "Saturday hours are now 10 am to 4 pm. The events desk is open until 3 pm.";
  async function newsletter(user, review = false) {
    await starter(user, 1);
    await user.fill(".screen [name=title]", "Prepare the library newsletter");
    await user.fill(
      ".screen [name=description]",
      "Prepare a local draft of the new hours for review.",
    );
    await setChecklist(
      user,
      "Confirm Saturday hours\nInclude the events desk closing time\nSave the local draft",
    );
    if (review) await user.selectOption("[name=reviewBy]", "1");
    await submit(user);
    await output(user, draft);
    await checks(user);
    await click(user, review ? "review" : "complete");
    assert.equal(await user.evaluate(() => task().s), review ? 2 : 3);
    return user.evaluate(() => task().id);
  }

  const personal = await profile();
  await personal.goto(server.url);
  await personal.locator(".personal-choice").press("Enter");
  await personal.waitForSelector("header");
  await synced(personal);
  await personal.waitForFunction(
    () => navigator.serviceWorker.controller !== null,
  );
  await capture(personal, "personal-welcome");
  await personal.context().setOffline(true);
  await server.stop();
  await titleOnly(personal);
  await capture(personal, "personal-title-only");
  const newsletterId = await newsletter(personal);
  await capture(personal, "offline-newsletter");
  await reload(personal);
  assert(
    await personal.evaluate(() =>
      document.documentElement.hasAttribute("data-personal-offline"),
    ),
  );
  assert.equal(await personal.evaluate(() => task().id), newsletterId);
  assert.equal(await personal.evaluate(() => task().s), 3);
  await personal.getByText(draft, { exact: true }).first().waitFor();
  await capture(personal, "offline-reopened");
  await personal.context().close();
  await server.restart();

  const user = await profile();
  await signup(user, server.url);
  assert.equal(await user.evaluate(() => db.tasks.length), 0);
  await capture(user, "welcome");
  await titleOnly(user);
  await capture(user, "title-only");
  const reviewer = await profile();
  await click(user, "go:settings");
  await click(user, "tab:2");
  await click(user, "invite");
  await user.fill(".screen [name=title]", "Eli Park");
  await submit(user);
  const code = await user.innerText(".screen code");
  await reviewer.goto(server.url);
  await reviewer.click("[data-mode=join]");
  for (const [k, v] of Object.entries({
    code,
    name: "Eli Park",
    username: "elipark",
    password: credentials.password,
    confirm: credentials.password,
  }))
    await reviewer.fill("[name=" + k + "]", v);
  await reviewer.click(".primary");
  await reviewer.click("text=I saved my key");
  await reviewer.waitForSelector("header");
  await reload(user);
  const sharedId = await newsletter(user, true);
  assert.equal(await user.locator("[data-a=approve]").count(), 0);
  await capture(user, "newsletter");
  await decide(
    sharedId,
    "approve",
    "I checked the Saturday and events desk hours.",
    draft,
  );
  assert.equal(await reviewer.evaluate(() => task().decision), "Approved");
  await capture(reviewer, "newsletter-approved");
  await reload(user);
  await click(user, "go:library");
  await click(user, "tab:1");
  await click(user, "sop:1");
  await user.fill(
    ".screen fieldset:not([hidden]) [name=text]",
    "New instructions for next month",
  );
  await submit(user);
  await user.click("dialog.sop-save [value=publish]");
  await synced(user);
  await server.restart();
  await reload(user);
  await click(user, "pr:0");
  await click(user, "open:" + sharedId);
  assert.equal(await user.evaluate(() => task().decision), "Approved");
  await click(user, "taskSop");
  assert.match(await user.innerText(".screen"), /Version 1/);
  assert.doesNotMatch(
    await user.innerText(".screen"),
    /New instructions for next month/,
  );
  await user.keyboard.press("Escape");
  assert.ok(
    await action(user, "taskSop").evaluate(
      (el) => el === document.activeElement,
    ),
  );
  await capture(user, "newsletter-recovered");
  await starter(user, 0);
  await user.fill(
    ".screen [name=title]",
    "Focus the task title when starting an SOP",
  );
  await user.fill(
    ".screen [name=description]",
    "Pressing a starter should focus its editable task title.",
  );
  await setChecklist(
    user,
    "Reproduce the missing focus on ae93656\nSkip the hidden procedure field\nVerify both starters with the keyboard",
  );
  await user.selectOption("[name=reviewBy]", "1");
  await submit(user);
  await output(user, "First attempt. The task title did not receive focus.");
  await click(user, "review");
  assert.equal(await user.locator("[data-a=approve]").count(), 0);
  async function decide(id, key, text, expected) {
    await reload(reviewer);
    await click(reviewer, "go:mine");
    await click(reviewer, "tab:1");
    await click(reviewer, "open:" + id);
    if (expected)
      await reviewer.getByText(expected, { exact: true }).first().waitFor();
    await click(reviewer, key);
    await reviewer.fill(".screen textarea", text);
    await submit(reviewer);
  }
  await decide(
    3,
    "revise",
    "Focus the first visible field and rerun the keyboard test.",
  );
  await capture(reviewer, "changes-requested");
  await reload(user);
  assert.equal(await user.evaluate(() => task().id), 3);
  await output(
    user,
    "Retry. Task title focused for both newsletter and patch starters.",
  );
  await checks(user);
  await click(user, "review");
  await decide(3, "approve", "The keyboard test passes for both starters.");
  await server.restart();
  await reload(user);
  assert.equal(await user.evaluate(() => task().id), 3);
  const details = user.locator("article details");
  assert.equal(await details.count(), 2);
  for (const summary of await details.locator("summary").all())
    await summary.press("Enter");
  assert.match(await details.first().innerText(), /Retry\./);
  assert.doesNotMatch(await details.first().innerText(), /First attempt/);
  assert.match(await details.last().innerText(), /First attempt/);
  assert.doesNotMatch(await details.last().innerText(), /Retry\./);
  await capture(user, "review-history");
  const backup = join(server.dir, "backup.json"),
    destination = join(server.dir, "rehearsal");
  const env = { VERITAS_DATA: server.dir };
  execFileSync(process.execPath, ["workspace.js", "backup", backup], { env });
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      ["workspace.js", "restore", backup, destination],
      { env },
    ),
  );
  assert.equal(report.locked, 2);
  assert.equal(report.counts.tasks, 3);
  const resetResult = execFileSync(
    process.execPath,
    ["server.js", "reset", report.owner],
    { env: { VERITAS_DATA: destination }, encoding: "utf8" },
  );
  const reset = (
    await readFile(JSON.parse(resetResult).keyFile, "utf8")
  ).trim();
  assert(reset && !resetResult.includes(reset));
  const recovered = await start({ VERITAS_DATA: destination });
  try {
    const owner = await profile(recovered.url);
    await owner.goto(recovered.url);
    await owner.click("[data-mode=recover]");
    const replacement = "restored workspace test phrase";
    for (const [field, value] of Object.entries({
      username: report.owner,
      code: reset,
      password: replacement,
      confirm: replacement,
    }))
      await owner.fill("[name=" + field + "]", value);
    await owner.click(".gate .primary");
    await owner.click("text=I saved my key");
    await owner.waitForSelector("header");
    await click(owner, "open:3");
    const history = owner.locator("article details");
    assert.equal(await history.count(), 2);
    await history.first().locator("summary").press("Enter");
    assert.match(await history.first().innerText(), /Retry\./);
    await click(owner, "taskSop");
    assert.match(await owner.innerText(".screen"), /Version 1/);
    await capture(owner, "restored-procedure");
  } finally {
    await recovered.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(requests, []);
  assert.deepEqual(await evidence(), files);
  if (dir) {
    await writeFile(
      join(dir, "walkthrough.json"),
      JSON.stringify(
        { files, [engine]: browser.version(), steps, errors, requests },
        null,
        2,
      ),
    );
    await verifyPilot(dir);
  }
}
