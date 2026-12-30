import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { start, signup, synced } from "./support.js";

const fields = {
  repository: "shop/checkout",
  environment: "Staging",
  components: "Checkout <form> and receipt",
  dependencies: "Catalog API",
  runbooks: "Restore the prior build",
  dataHandling: "Use fictional orders only",
};

for (const personal of [true, false])
  for (const width of [320, 1440])
    test(
      "Optional project details persist on " +
        (personal ? "personal" : "shared") +
        " at " +
        width,
      async (t) => {
        const server = await start();
        t.after(() => server.close());
        const browser = await browserFor(t);
        const page = await browser.newPage({
          viewport: { width, height: 780 },
        });
        page.setDefaultTimeout(6500);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        if (personal) {
          await page.goto(server.url + "/?personal");
          await page.waitForSelector("header");
          await page.waitForFunction(() => navigator.serviceWorker.controller);
          await page.context().setOffline(true);
        } else await signup(page, server.url);
        async function submit(form) {
          await form.locator("button.primary").press("Enter");
          await synced(page);
          await page.reload();
          await page.waitForSelector("header");
        }
        await page.evaluate(() => action("project"));
        const create = page.locator("[data-form=project]");
        await create.locator("[name=title]").fill("Launch campaign");
        await create.locator("summary").press("Enter");
        await create
          .locator("[name=guide]")
          .fill("Use the approved product photos.");
        await submit(create);
        const blank = await page.evaluate(() => projectInfo(p));
        assert.equal(blank.guide, "Use the approved product photos.");
        assert.equal(blank.owner, -1);
        for (const name of Object.keys(fields)) assert.equal(blank[name], "");
        await page.evaluate(() => action("rename"));
        const edit = page.locator("[data-form=rename]");
        await edit.locator("summary").press("Enter");
        for (const [name, value] of Object.entries(fields))
          await edit.locator("[name=" + name + "]").fill(value);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await submit(edit);
        const context = await page.evaluate(() => chatContext());
        assert.equal(context.name, "Launch campaign");
        for (const value of [...Object.values(fields), blank.guide])
          assert.ok(!JSON.stringify(context).includes(value));
        await page.evaluate(() => go("mine", 3));
        const resources = page.getByText("Playbooks and project details", {
          exact: true,
        });
        await resources.press("Enter");
        await page
          .getByText("Project guide", { exact: true })
          .first()
          .press("Enter");
        const guide = await page
          .locator("details.project-guide details.project-guide[open]")
          .first()
          .innerText();
        assert.ok(guide.includes(blank.guide));
        for (const value of Object.values(fields))
          assert.ok(guide.includes(value), value);
        await page.locator("[data-a=homePlaybooks]").press("Enter");
        await page.waitForSelector("[data-a=newSop]");
        assert.deepEqual(errors, []);
      },
    );
