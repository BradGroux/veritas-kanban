import { webkit } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { start, launch, signup, synced } from "./support.js";
for (const engine of process.env.TEST_WEBKIT
  ? ["chrome", "webkit"]
  : ["chrome"])
  for (const personal of [false, true])
    test(
      "Library revision, reference links and skill export " +
        (personal ? "personal" : "team") +
        " in " +
        engine,
      async (t) => {
        const server = await start(),
          browser =
            engine === "chrome"
              ? await launch()
              : await webkit.launch({
                  executablePath: process.env.TEST_WEBKIT,
                });
        t.after(async () => {
          await browser.close();
          await server.close();
        });
        const p = await browser.newPage();
        p.setDefaultTimeout(12000);
        p.on("pageerror", (err) => console.error(err.message));
        if (personal) {
          await p.goto(server.url + "/?personal");
          await p.waitForSelector("header");
        } else await signup(p, server.url);
        const open = (i) => p.evaluate((i) => go("library", i), i);
        const click = (a) =>
          p
            .locator('[data-a="' + a + '"]')
            .first()
            .click();
        const fill = (k, v) => p.fill(".screen [name=" + k + "]", v);
        const save = async () => {
          await p.click(".screen .primary");
          await p.waitForSelector(".screen", { state: "hidden" });
          await synced(p);
        };
        await open(0);
        await p.getByRole("button", { name: "Tasks", exact: true }).waitFor();
        await p.getByText("Use template", { exact: true }).first().waitFor();
        await open(2);
        await click("addAction:0");
        await fill("title", "Lookup");
        await fill("inputs", "Project ID");
        await p.selectOption("[name=effect]", { label: "Delete" });
        assert.ok(await p.isDisabled("[name=approval] option:last-child"));
        await save();
        assert.equal(
          await p.evaluate(() => db.actions[0].name),
          "Project records",
        );
        await click("removeAction:1");
        await save();
        await open(4);
        await click("editReference");
        await fill("title", "Style");
        await fill("summary", "House style");
        await fill("body", "Private example");
        await p.check('[name=sops][value="0"]');
        await save();
        await open(3);
        const trigger = p.getByRole("button", {
          name: "New skill",
          exact: true,
        });
        assert.equal(
          await p.getByText("Start with an example").isVisible(),
          false,
        );
        await trigger.click();
        await p.keyboard.press("Escape");
        assert.equal(
          await trigger.evaluate((e) => e === document.activeElement),
          true,
        );
        await trigger.press("Enter");
        await click("editSkill");
        assert.equal(await p.inputValue(".screen [name=title]"), "");
        await click("close");
        await trigger.click();
        await click("editSkill:example");
        await p.check("[name=references]");
        await save();
        await p.reload();
        await p.waitForSelector("header");
        await open(2);
        assert.equal(await p.locator(".library-row").count(), 2);
        await p.getByText("Lookup", { exact: true }).waitFor();
        await open(1);
        await click("readSop:0");
        await p.getByRole("button", { name: "Style", exact: true }).click();
        await p.getByText("Private example").waitFor();
        await click("close");
        await open(3);
        await trigger.click();
        await p.getByText("Start with an example").waitFor();
        await p.keyboard.press("Escape");
        await p.getByText("Read skill").click();
        const download = p.waitForEvent("download");
        await p.getByText("Download SKILL.md").click();
        const file = await readFile(await (await download).path(), "utf8");
        assert.match(file, /reviewing-release-notes/);
        assert.ok(!file.includes("Private example"));
        await click("close");
        await open(4);
        await p.getByText("Remove", { exact: true }).click();
        await save();
        assert.deepEqual(
          await p.evaluate(() => db.resources[0].references),
          [],
        );
      },
    );

test("Library menu and SOP labels stay together on a small screen", async (t) => {
  const server = await start(),
    browser = await launch();
  t.after(async () => {
    await browser.close();
    await server.close();
  });
  const p = await browser.newPage({ viewport: { width: 320, height: 750 } });
  p.setDefaultTimeout(5000);
  await p.goto(server.url + "/?personal");
  await p.waitForSelector("header");
  await p.evaluate(() => go("library", 3));
  await p.getByRole("button", { name: "New skill" }).click();
  const menu = await p.locator("#skill-options").boundingBox();
  assert(menu.x > 0 && menu.x + menu.width < 320);
  await p.keyboard.press("Escape");
  await p.evaluate(() => go("library", 4));
  await p.getByRole("button", { name: "New reference" }).click();
  const row = p.locator(".resource-links label").first();
  await row.locator("span").click();
  assert(await row.locator("input").isChecked());
  const box = await row.locator("input").boundingBox(),
    name = await row.locator("span").boundingBox();
  assert(box.width >= 16 && box.width <= 24);
  assert(Math.abs(name.x - box.x - box.width) <= 12);
  assert(name.x + name.width <= 320);
});
