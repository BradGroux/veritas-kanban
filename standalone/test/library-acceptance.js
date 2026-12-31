import assert from "node:assert/strict";
import { start, signup, synced, launch } from "./support.js";
import { webkit } from "playwright";
import { guidance, starters } from "../public/catalog.js";
const engines = ["Chrome", "WebKit"];
if (process.env.LIBRARY_BROWSER) {
  assert.ok(engines.includes(process.env.LIBRARY_BROWSER), "Choose Chrome or WebKit.");
  engines.splice(0, engines.length, process.env.LIBRARY_BROWSER);
}
for (const engine of engines)
  for (const width of [320, 1440]) {
    const s = await start(),
      browser = engine === "Chrome" ? await launch() : await webkit.launch();
    try {
      const p = await browser.newPage({ viewport: { width, height: 840 } });
      p.setDefaultTimeout(5000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (r.url().includes("/api/agent")) errors.push(r.url());
      });
      if (width === 320) {
        await p.goto(s.url + "/?personal");
        await p.waitForSelector("header");
        await synced(p);
      } else await signup(p, s.url);
      const original = await p.evaluate(() => db.templates);
      const open = async () => {
        await p.evaluate(() => action("browseTemplates"));
        await p.waitForSelector("[data-templates]");
      };
      const pick = p.locator("[data-templates]"),
        title = p.locator(".screen [name=title]");
      await open();
      await pick.selectOption({ label: "Blank task" });
      assert.equal(await title.inputValue(), "");
      for (const [name, steps] of original.slice(0, 2)) {
        await pick.selectOption({ label: name });
        assert.equal(await title.inputValue(), name);
        assert.deepEqual(
          await p
            .locator(".step-value")
            .evaluateAll((es) => es.map((e) => e.value)),
          steps.split("\n"),
        );
      }
      await p.locator(".step-value").first().fill("Discard");
      await p.locator(".screen [data-a=close]:visible").first().press("Enter");
      await synced(p);
      assert.equal(await p.evaluate(() => db.tasks.length), 0);
      for (let i = 0; i < 2; i++) {
        await open();
        await pick.selectOption({ label: original[0][0] });
        await title.fill("Change " + i);
        await p
          .locator(".step-value")
          .first()
          .fill("Inspect " + i);
        await p.locator(".screen .primary").press("Enter");
        await synced(p);
        await p.reload();
        await p.waitForSelector("header");
      }
      const data = await p.evaluate(() => db);
      assert.deepEqual(data.templates, original);
      assert.equal(data.tasks.length, 2);
      for (let i = 0; i < 2; i++)
        assert.equal(
          data.tasks.find((t) => t.title === "Change " + i).checks[0][0],
          "Inspect " + i,
        );
      await open();
      await pick.selectOption("sop:0");
      const policy = p
        .locator("details")
        .filter({ has: p.getByText("Procedure and policy", { exact: true }) });
      assert.equal(await policy.evaluate((d) => d.open), false);
      await policy.locator("summary").first().press("Enter");
      assert.equal(await policy.evaluate((d) => d.open), true);
      await p.locator(".screen [data-a=close]:visible").first().press("Enter");
      await synced(p);
      await p.waitForSelector("header");
      await p.evaluate(() => go("library", 1));
      const press = (a) =>
        p
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .press("Enter");
      await press("newSop");
      await press("catalog");
      const search = p.getByRole("searchbox");
      for (const r of guidance) {
        await search.fill(r.title);
        await p.getByText(r.title, { exact: true }).first().waitFor();
      }
      await search.fill("");
      for (const [index, starter] of starters.entries()) {
        const entry = p.locator(".sop-catalog [data-entry]").nth(index);
        assert.equal(await entry.locator("h3").innerText(), starter.name);
        await entry.locator("summary").first().press("Enter");
        assert.deepEqual(
          await entry.locator("ol li").allTextContents(),
          starter.steps,
        );
        assert.ok(starter.steps.every((s) => s.includes(" — ")));
        assert.ok((await entry.innerText()).includes(starter.example));
        assert.ok((await entry.innerText()).includes(starter.success));
        await entry.getByText("Developer view").press("Enter");
        const draft = JSON.parse(await entry.locator("pre").innerText());
        assert.equal(draft.starterId, starter.id);
        assert.equal(draft.starterVersion, starter.version);
        await entry.locator("summary").first().press("Enter");
      }
      for (const index of starters.keys()) {
        if (index) {
          await press("newSop");
          await press("catalog");
        }
        await press("starter:" + index);
        await p.click(".screen button.primary");
        await synced(p);
      }
      for (const [i, starter] of starters.entries()) {
        await p.evaluate(() => go("library", 1));
        await press("startSop:" + (3 + i));
        await p.click(".screen button.primary");
        await synced(p);
        await p.evaluate(() => go("library", 1));
        await press("sop:" + (3 + i));
        await p.fill(".screen [name=text]:visible", "Replacement step");
        await p.click(".screen button.primary");
        await p.click("dialog.sop-save [value=publish]");
        await synced(p);
        await p.reload();
        await p.waitForSelector("header");
        const record = await p.evaluate(
          (i) => ({
            copy: db.tasks.find(
              (t) => t.procedure?.starterId === db.sops[i].starterId,
            )?.procedure,
            revision: db.sops[i].version,
          }),
          3 + i,
        );
        assert.equal(record.revision, 2);
        assert.deepEqual(record.copy.steps, starter.steps);
      }
      assert.deepEqual(errors, []);
      console.log(engine, width, "pass");
    } finally {
      await browser.close();
      await s.close();
    }
  }
