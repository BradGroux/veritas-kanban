import { webkit } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced } from "./support.js";

async function setup(t, personal = true) {
  const server = await start();
  t.after(() => server.close());
  const browser = process.env.TEST_WEBKIT
    ? await webkit.launch({ executablePath: process.env.TEST_WEBKIT })
    : await launch();
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  if (personal) await page.goto(server.url + "/?personal");
  else await signup(page, server.url);
  await page.waitForSelector("header");
  await synced(page);
  return {
    page,
    click: (a) =>
      page
        .locator('[data-a="' + a + '"]:visible')
        .first()
        .click(),
    reload: async () => {
      await page.reload();
      await page.waitForSelector("header:visible, .review-page[open] [aria-label='Recovered draft']");
    },
  };
}

for (const personal of [true, false])
  test(
    "Refresh restores unsaved Library fields only in the current tab and respects Cancel " +
      personal,
    async (t) => {
      const { page, click, reload } = await setup(t, personal);
      await click("go:library");
      await click("tab:4");
      await click("editReference");
      await page.fill("[name=title]", "Review notes");
      await page.fill("[name=body]", "Unfinished\n<sample>");
      await page.check('[name=sops][value="1"]');
      for (let i = 0; i < 2; i++) {
        await reload();
        assert.equal(
          await page.inputValue("[name=body]"),
          "Unfinished\n<sample>",
        );
        assert.equal(await page.isChecked('[name=sops][value="1"]'), true);
        assert.equal(
          await page.evaluate(() => resourcesOf("Reference").length),
          0,
        );
      }
      const other = await page.context().newPage();
      await other.goto(page.url());
      await other.waitForSelector("header");
      assert.equal(await other.locator(".screen").count(), 0);
      await other.close();
      await click("close");
      await reload();
      assert.equal(await page.locator(".screen").count(), 0);
      await click("tab:2");
      await click("addAction");
      await page.fill("[name=title]", "Lookup");
      await page.selectOption("[name=effect]", { index: 1 });
      await reload();
      assert.equal(await page.inputValue("[name=title]"), "Lookup");
      assert.equal(
        await page.locator("[name=approval] option").nth(1).isDisabled(),
        true,
      );
    },
  );
test("Refresh preserves checklist, task editor, comment and unsent chat without posting", async (t) => {
  const { page, click, reload } = await setup(t);
  await click("new");
  await page.fill(".compose-title", "Not created");
  await page.fill(".step-value", "Check this");
  await page.click(".add-step");
  await page.locator(".step-value").last().fill("Then this");
  await synced(page);
  await reload();
  assert.equal(await page.inputValue(".compose-title"), "Not created");
  assert.deepEqual(
    await page
      .locator(".step-value")
      .evaluateAll((xs) => xs.map((x) => x.value)),
    ["Check this", "Then this"],
  );
  await click("close");
  await click("new");
  await page.click(".task-actions button.primary");
  await synced(page);
  await click("section:History");
  await page.fill("[data-form=comment] input", "Pending comment");
  await click("go:chat");
  await page.fill("[data-form=chat] textarea", "Do not send");
  await reload();
  assert.equal(
    await page.inputValue("[data-form=chat] textarea"),
    "Do not send",
  );
  await click("chatClose");
  assert.equal(
    await page.inputValue("[data-form=comment] input"),
    "Pending comment",
  );
  await click("edit:description");
  await page.fill("#actions textarea", "Unfinished description");
  await reload();
  assert.equal(
    await page.inputValue("#actions textarea"),
    "Unfinished description",
  );
  assert.notEqual(
    await page.evaluate(() => task().desc),
    "Unfinished description",
  );
  await page.click("#actions button.primary");
  await synced(page);
  await reload();
  assert.equal(await page.locator(".screen").count(), 0);
  assert.equal(
    await page.evaluate(() => task().desc),
    "Unfinished description",
  );
});
test("Refresh keeps the active SOP format and review details", async (t) => {
  const { page, click, reload } = await setup(t);
  await click("go:library");
  await click("tab:1");
  await click("newSop");
  await click("sop");
  await page.selectOption("[name=format]", "agent");
  await page.fill("fieldset:visible [name=title]", "Agent draft");
  await page.fill("fieldset:visible [name=text]", "Read evidence");
  await page.getByRole("button", { name: "Save SOP", exact: true }).click();
  await page.fill("dialog.sop-save [name=proof]", "Attach the test report");
  await reload();
  assert.equal(
    await page.inputValue("dialog.sop-save[open] [name=proof]"),
    "Attach the test report",
  );
  await page.keyboard.press("Escape");
  await reload();
  assert.equal(
    await page.inputValue("fieldset:visible [name=title]"),
    "Agent draft",
  );
  assert.equal(await page.inputValue("[name=format]"), "agent");
});

test("Changed shared defaults keep the new value and offer the draft for copying", async (t) => {
  const { page, click, reload } = await setup(t, false);
  await click("go:library");
  await click("tab:2");
  await click("addAction:0");
  await page.fill(".screen [name=title]", "My draft");
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.click('[data-a="go:library"]');
  await other.click('[data-a="tab:2"]');
  await other.click('[data-a="addAction:0"]');
  await other.fill(".screen [name=title]", "New shared title");
  await other.click(".screen button.primary");
  await synced(other);
  await reload();
  assert.match(
    await page.getByLabel("Recovered draft").inputValue(),
    /My draft/,
  );
  assert.equal(
    await page.evaluate(() => toolsCatalog().at(-1).name),
    "New shared title",
  );
  await reload();
  assert.match(
    await page.getByLabel("Recovered draft").inputValue(),
    /My draft/,
  );
});

test("Profile restores only within the account and password forms stay out of storage", async (t) => {
  const { page, click, reload } = await setup(t, false);
  await click("go:settings");
  await page.fill("[data-form=name] input", "Display draft");
  await reload();
  assert.equal(
    await page.inputValue("[data-form=name] input"),
    "Display draft",
  );
  await page.evaluate(() => {
    window.addEventListener("pagehide", () => {
      const draft = JSON.parse(sessionStorage.getItem(reloadDraftKey));
      draft.scope = "other";
      sessionStorage.setItem(reloadDraftKey, JSON.stringify(draft));
    });
  });
  await reload();
  assert.notEqual(
    await page.inputValue("[data-form=name] input"),
    "Display draft",
  );
  await page.evaluate(() => action("password"));
  await page.fill("[name=current]", "test-secret");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem(reloadDraftKey)),
    null,
  );
  await reload();
  assert.equal(await page.locator("[name=current]").count(), 0);
});

test("Refresh retains example skill edits, project fields and task template context", async (t) => {
  const { page, click, reload } = await setup(t);
  await click("go:library");
  await click("tab:3");
  await page.getByRole("button", { name: "New skill", exact: true }).click();
  await click("editSkill:example");
  await page.fill(".screen [name=body]", "Edited instructions");
  await reload();
  assert.equal(
    await page.inputValue(".screen [name=body]"),
    "Edited instructions",
  );
  assert.equal(
    await page.inputValue(".screen [name=title]"),
    "reviewing-release-notes",
  );
  await click("close");
  await click("project");
  await page.fill(".screen [name=title]", "New project draft");
  await page.click(".screen .project-trigger");
  await page.click(".screen [data-symbol-choice=Globe]");
  await page.click('.screen .project-tones [aria-label="Rose"]');
  await reload();
  assert.equal(await page.inputValue(".screen [name=projectTone]"), "Rose");
  await page.waitForSelector(".screen .project-trigger [data-symbol=Globe]");
  assert.equal(
    await page.inputValue(".screen [name=title]"),
    "New project draft",
  );
  await click("close");
  await click("tab:0");
  await click("use:0");
  await page.fill(".compose-title", "From template");
  await reload();
  assert.equal(await page.inputValue(".compose-title"), "From template");
  assert.equal(await page.inputValue("[data-templates]"), "0");
});
