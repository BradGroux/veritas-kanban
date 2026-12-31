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
  if (process.env.WALKTHROUGH_CLIPS) await page.waitForTimeout(750);
  await action(page, key).click();
  await synced(page);
}
async function submit(page) {
  if (process.env.WALKTHROUGH_CLIPS) {
    const button = page.locator(".screen button.primary:visible").first();
    await button.scrollIntoViewIfNeeded();
    assert.ok(await button.evaluate(el => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight && left >= 0 && right <= innerWidth;
    }), "Keep the submit button in the recording");
    await page.waitForTimeout(1100);
  }
  await page.click(".screen button.primary");
  await synced(page);
}
async function reload(page) {
  await page.reload();
  await page.waitForSelector("header");
  await synced(page);
}
const journey = "Local first use, pricing and two-profile patch review";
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
    page.setDefaultTimeout(8000);
    if (process.env.WALKTHROUGH_CLIPS) {
      for (const method of ["click", "fill", "selectOption"]) {
        const perform = page[method].bind(page);
        page[method] = async (...args) => {
          if (recording) await page.waitForTimeout(850);
          return perform(...args);
        };
      }
    }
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
  async function capture(page, label, supplemental = false) {
    const step = {
      label,
      elapsedMs: Math.round(performance.now() - startTime),
      offline: await page.evaluate(() => !navigator.onLine),
    };
    if (dir) {
      await page.evaluate(() => window.scrollTo(0, 0));
      // A full-page screenshot alone leaves the fixed sidebar at viewport height.
      // Resize only the still, then restore the interaction viewport for the video.
      const viewport = page.viewportSize();
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      const expand = !supplemental && height > viewport.height;
      // Finish any frame already underway before changing the viewport.
      takingStill = true;
      await frame;
      let image;
      try {
        if (expand) await page.setViewportSize({ ...viewport, height });
        await page.mouse.move(0, 0);
        image = await page.screenshot({
          fullPage: true,
          animations: "disabled",
          caret: "hide",
        });
      } finally {
        if (expand) await page.setViewportSize(viewport);
        takingStill = false;
      }
      await writeFile(join(supplemental ? clips : dir, label + ".png"), image);
      step.sha256 = createHash("sha256").update(image).digest("hex");
    }
    if (!supplemental) steps.push(step);
  }
  // Record only the named segments. Account setup and recovery must never appear.
  const clips = process.env.WALKTHROUGH_CLIPS;
  let recording, frame, takingStill = false;
  async function begin(page, name) {
    if (!clips) return;
    assert(!recording);
    const path = join(clips, name);
    await mkdir(path, { recursive: false });
    let index = 0,
      stop = false;
    const frames = (async () => {
      while (!stop) {
        const start = performance.now();
        if (takingStill) {
          await page.waitForTimeout(25);
          continue;
        }
        frame = page.screenshot({
          timeout: 30000,
          path: join(path, String(index++).padStart(5, "0") + ".png"),
        });
        await frame;
        await page.waitForTimeout(
          Math.max(1, 125 - (performance.now() - start)),
        );
      }
    })();
    recording = async () => {
      await page.waitForTimeout(1400);
      stop = true;
      await frames;
      recording = undefined;
    };
    await page.waitForTimeout(650);
  }
  async function titleOnly(user) {
    await user.keyboard.press("n");
    await user.waitForSelector(".screen [name=title]:focus");
    assert.equal(await user.locator(".screen [required]").count(), 1);
    assert.equal(await user.locator(".screen .agent-choice").count(), 0);
    assert.equal(await user.inputValue(".screen [name=title]"), "");
    await user.keyboard.type("Verify checkout on Safari", {
      delay: clips ? 75 : 0,
    });
    await submit(user);
    assert.match(
      await user.innerText("article h1"),
      /^Verify checkout on Safari$/,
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
    // A draft can finish saving while the editor is still open. Wait for the
    // task itself to show this revision before opening the checklist.
    await user.locator(".screen").waitFor({ state: "hidden" });
    await user.waitForFunction(value => task()?.output === value, text);
    if (await user.evaluate(() => taskSection !== "Plan"))
      await click(user, "section:Plan");
  }
  async function checks(user) {
    const count = await user.locator('[data-change^="check:"]').count();
    assert.ok(count >= 3, JSON.stringify(await user.evaluate(() => ({
      page, taskSection, checks: task()?.checks.length, editor: !!document.querySelector(".screen")
    }))));
    for (let i = 0; i < count; i++) {
      if (clips) await user.waitForTimeout(550);
      await user.locator('[data-change="check:' + i + '"]').press("Space");
      await synced(user);
    }
    assert.equal(
      await user.locator('[data-change^="check:"]:checked').count(),
      count,
    );
  }
  const draft =
    "Pro costs $24 a month or $240 a year. The annual plan saves $48.";
  async function pricing(user, review = false) {
    await starter(user, 1);
    await user.fill(".screen [name=title]", "Update the pricing page");
    await user.fill(
      ".screen [name=description]",
      "Compare the Pro plan on staging with the approved rate card.",
    );
    await setChecklist(
      user,
      "Check the monthly rate\nVerify the annual total\nCalculate annual savings",
    );
    if (review) await user.selectOption("[name=reviewBy]", "1");
    await submit(user);
    await output(user, draft);
    await showReviewAction(user, review ? "review" : "complete");
    await checks(user);
    await showReviewAction(user, review ? "review" : "complete");
    await click(user, review ? "review" : "complete");
    assert.equal(await user.evaluate(() => task().s), review ? 2 : 3);
    return user.evaluate(() => task().id);
  }

  // Publish a business procedure from scratch in a separate first-use profile.
  const operations = await profile();
  await operations.goto(server.url + "/?personal");
  await operations.waitForSelector("header");
  await synced(operations);
  await click(operations, "go:library");
  await click(operations, "tab:1");
  await click(operations, "newSop");
  await click(operations, "sop");
  await operations.selectOption(".screen [name=format]", "business");
  const name = "Prepare the launch briefing";
  const agenda = [
    "Confirm speakers",
    "Check the guest list",
    "Share the agenda",
  ];
  await operations.fill(".screen [name=title]", name);
  await operations.fill(".screen [name=text]", agenda.join("\n"));
  await operations
    .getByRole("textbox", { name: "Revision notes", exact: true })
    .fill("First briefing checklist");
  await operations
    .getByRole("button", { name: "Save SOP", exact: true })
    .click();
  await operations.locator('dialog.sop-save[open] [value="publish"]').click();
  await synced(operations);
  await reload(operations);
  assert.equal(await operations.evaluate(() => db.tasks.length), 0);
  await starter(operations, 3);
  assert.equal(await operations.inputValue(".screen [name=title]"), name);
  await submit(operations);
  await operations.waitForSelector("article h1");
  assert.deepEqual(
    await operations.locator(".check-line").allInnerTexts(),
    agenda,
  );
  await checks(operations);
  await click(operations, "complete");
  await reload(operations);
  assert.equal(await operations.evaluate(() => task().s), 3);
  await click(operations, "taskSop");
  assert.match(await operations.innerText(".screen"), /Version 1/);
  await operations.close();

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
  await begin(personal, "first-task");
  await titleOnly(personal);
  await recording?.();
  await capture(personal, "personal-title-only");
  await begin(personal, "offline-pricing");
  const pricingId = await pricing(personal);
  await capture(personal, "offline-pricing");
  if (clips) await personal.waitForTimeout(1200);
  await reload(personal);
  assert(
    await personal.evaluate(() =>
      document.documentElement.hasAttribute("data-personal-offline"),
    ),
  );
  assert.equal(await personal.evaluate(() => task().id), pricingId);
  assert.equal(await personal.evaluate(() => task().s), 3);
  await personal.getByText(draft, { exact: true }).first().waitFor();
  await capture(personal, "offline-reopened");
  await recording?.();
  if (clips) {
    await click(personal, "go:library");
    await click(personal, "tab:3");
    await personal.setViewportSize({ width: 1280, height: 1024 });
    await begin(personal, "skills");
    await personal
      .getByRole("button", { name: "New skill", exact: true })
      .click();
    await click(personal, "editSkill:example");
    const saveSkill = personal.getByRole("button", { name: "Save skill", exact: true });
    await saveSkill.waitFor();
    assert.ok(await saveSkill.evaluate(button => {
      const { top, bottom, left, right } = button.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight - 16 && left >= 0 && right <= innerWidth;
    }), "Leave room below Save skill when the example first opens");
    await personal.waitForTimeout(1200);
    await submit(personal);
    const readSkill = personal.getByRole("button", { name: "Read skill", exact: true }).first();
    await readSkill.waitFor();
    await personal.waitForTimeout(1500);
    await readSkill.click();
    await personal.getByText("Download SKILL.md").first().waitFor();
    await recording();
    await personal.setViewportSize({ width: 1280, height: 900 });
    await capture(personal, "skill-detail", true);
    await click(personal, "pr:0");
    await personal.setViewportSize({ width: 390, height: 844 });
    await begin(personal, "phone");
    await personal
      .getByRole("button", { name: "New task", exact: true })
      .first()
      .click();
    await personal
      .locator(".screen [name=title]")
      .pressSequentially("Check mobile pricing", { delay: 75 });
    await submit(personal);
    assert.equal(
      await personal.innerText("article h1"),
      "Check mobile pricing",
    );
    await recording();
    const firstCheck = personal.getByRole("button", { name: "Add the first check" });
    assert.ok(await firstCheck.evaluate(button =>
      button.offsetWidth < button.closest("section").clientWidth
    ));
    await capture(personal, "phone-task", true);
  }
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
  await click(user, "pr:0");
  await user.locator("header .project-title").waitFor();
  await begin(user, "submit-review");
  const sharedId = await pricing(user, true);
  assert.equal(await user.locator("[data-a=approve]").count(), 0);
  await capture(user, "pricing");
  await recording?.();
  await decide(
    sharedId,
    "approve",
    "Both prices match the rate card. Twelve monthly payments cost $288, so annual billing saves $48.",
    draft,
  );
  assert.equal(await reviewer.evaluate(() => task().decision), "Approved");
  await capture(reviewer, "pricing-approved");
  await reload(user);
  await begin(user, "version-history");
  await click(user, "go:library");
  await click(user, "tab:1");
  await click(user, "sop:1");
  const controlTops = await user.locator(
    ".screen fieldset:not([hidden]) :is([name=approver], [name=effective], [name=reviewDate])",
  ).evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().top));
  assert.equal(controlTops.length, 3);
  assert.equal(new Set(controlTops).size, 1, JSON.stringify(controlTops));
  await user.fill(
    ".screen fieldset:not([hidden]) [name=text]",
    "Check regional taxes before launch",
  );
  await submit(user);
  await user.click("dialog.sop-save[open] [value=publish]");
  await synced(user);
  // Show the normal workflow first. Verify the same snapshot again after recovery.
  async function viewOriginalProcedure() {
    await click(user, "pr:0");
    await click(user, "open:" + sharedId);
    assert.equal(await user.evaluate(() => task().decision), "Approved");
    await click(user, "taskSop");
    const firstVersion = await user.innerText(".screen");
    assert.match(firstVersion, /Version 1/);
    assert.doesNotMatch(firstVersion, /Check regional taxes before launch/);
    if (recording) await recording();
    await user.keyboard.press("Escape");
    assert.ok(
      await action(user, "taskSop").evaluate(
        (el) => el === document.activeElement,
      ),
    );
  }
  if (clips) {
    await user.waitForTimeout(1600);
    await viewOriginalProcedure();
  }
  await server.restart();
  await reload(user);
  await viewOriginalProcedure();
  await capture(user, "pricing-recovered");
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
  async function showReviewAction(page, key) {
    if (!recording) return;
    const button = action(page, key);
    await button.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    assert.ok(await button.evaluate(el => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= 16 && bottom <= innerHeight - 16;
    }), "Frame the whole " + key + " action");

  }
  async function decide(id, key, text, expected) {
    await reload(reviewer);
    await click(reviewer, "go:mine");
    await begin(
      reviewer,
      key === "revise"
        ? "request-changes"
        : id === 3
          ? "accept-revision"
          : "approval",
    );
    await click(reviewer, "tab:1");
    await click(reviewer, "open:" + id);
    if (expected)
      await reviewer.getByText(expected, { exact: true }).first().waitFor();
    if (id === 3 && key === "approve") {
      const restore = reviewer.getByRole("button", { name: "Restore as draft" });
      assert.ok(await restore.evaluate((button) => {
        const note = button.closest(".note");
        return button.offsetWidth < note.clientWidth / 2 &&
          button.getBoundingClientRect().left === note.querySelector("p").getBoundingClientRect().left;
      }));
    }
    await showReviewAction(reviewer, key);
    await click(reviewer, key);
    await reviewer.fill(".screen textarea", text);
    await submit(reviewer);
    await recording?.();
  }
  await decide(
    3,
    "revise",
    "Focus the first visible field and rerun the keyboard test.",
  );
  await capture(reviewer, "changes-requested");
  await reload(user);
  await begin(user, "resubmit");
  assert.equal(await user.evaluate(() => task().id), 3);
  await output(
    user,
    "Retry. Task title focused for both pricing and patch starters.",
  );
  await checks(user);
  await showReviewAction(user, "review");
  await click(user, "review");
  await recording?.();
  await decide(3, "approve", "The keyboard test passes for both starters.");
  await server.restart();
  await reload(user);
  assert.equal(await user.evaluate(() => task().id), 3);
  const details = user.locator("article details");
  assert.equal(await details.count(), 2);
  if (clips) {
    await user.locator("article .entry.decision").first().evaluate((entry) =>
      entry.scrollIntoView({ block: "start", behavior: "instant" }),
    );
  }
  await begin(user, "decisions");
  for (const summary of await details.locator("summary").all()) {
    if (clips) await user.waitForTimeout(1200);
    await summary.press("Enter");
    if (clips) {
      await user.locator("article .entry.decision").first().evaluate((entry) =>
        entry.scrollIntoView({ block: "start", behavior: "instant" }),
      );
    }
  }
  const latestAttempt = await details.first().innerText();
  assert.match(latestAttempt, /Retry\./);
  assert.doesNotMatch(latestAttempt, /First attempt/);
  const earlierAttempt = await details.last().innerText();
  assert.match(earlierAttempt, /First attempt/);
  assert.doesNotMatch(earlierAttempt, /Retry\./);
  const decisions = user.locator("article .entry.decision > div > small");
  assert.deepEqual(
    await decisions.allTextContents(),
    await user.evaluate(() => task().events.filter(e => e[3] === "decision").map(e => e[2]).reverse()),
  );
  assert.equal(await user.locator("article .entry.decision > div > small[title]").count(), 2);
  if (clips) {
    // Keep both reviewed revisions on screen before the full-page capture resets scroll.
    for (const entry of await user.locator("article .entry.decision").all()) {
      const box = await entry.boundingBox();
      assert(box && Math.round(box.y) >= 0 && box.y + box.height <= user.viewportSize().height, JSON.stringify(box));
    }
    await user.waitForTimeout(4500);
  }
  await recording?.();
  await capture(user, "review-history");
  const native = process.env.VERITAS_TEST_NATIVE;
  const backup = join(server.dir, native ? "backup.vknative" : "backup.json");
  const destination = join(server.dir, "rehearsal");
  const operator = (dir, action, ...args) =>
    execFileSync(
      native || process.execPath,
      native ? ["operator", action, ...args] :
        [action === "reset" ? "server.js" : "workspace.js", action, ...args],
      { env: { VERITAS_DATA: dir }, encoding: "utf8", timeout: 30000 },
    );
  const archive = operator(server.dir, "backup", backup);
  if (native)
    assert.deepEqual(JSON.parse(operator(server.dir, "verify", backup)), JSON.parse(archive));
  const report = JSON.parse(operator(server.dir, "restore", backup, destination));
  assert.equal(report.locked, 2);
  assert.equal(report.counts.tasks, 3);
  const resetResult = operator(destination, "reset", report.owner);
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
    assert.equal(await owner.evaluate(() => task().procedure.name), "Release a patch");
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
