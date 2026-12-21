import test from "node:test";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { start, launch, signup, synced, credentials } from "./support.js";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

for (const engine of process.env.TEST_WEBKIT
  ? ["chrome", "webkit"]
  : ["chrome"])
  test(
    "Authenticated static HTML preview under production headers in " + engine,
    async (t) => {
      const server = await start({ NODE_ENV: "production" });
      t.after(() => server.close());
      const browser =
        engine === "chrome"
          ? await launch()
          : await webkit.launch({ executablePath: process.env.TEST_WEBKIT });
      t.after(() => browser.close());
      const owner = await browser.newPage();
      await signup(owner, server.url);
      await owner.close();
      const page = await browser.newPage({
        viewport: { width: engine === "chrome" ? 1440 : 320, height: 850 },
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (req) => {
        if (req.url().includes("omitted-resource")) errors.push(req.url());
      });
      page.setDefaultTimeout(8000);
      const response = await page.goto(server.url);
      const policy = response.headers()["content-security-policy"];
      for (const rule of [
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
      ])
        assert.ok(policy.includes(rule));
      await page.fill("[name=username]", credentials.username);
      await page.fill("[name=password]", credentials.password);
      await page.click(".gate .primary");
      await page.waitForSelector("header");
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Publish newsletter");
      async function save() {
        await page.click(".screen button.primary");
        await synced(page);
      }
      await save();
      const click = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .click();
      await click("section:Results");
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        click("chooseSource"),
      ]);
      const article = (title) =>
        "<article><h1>" +
        title +
        '</h1><p>Saturday &amp; Sunday</p><img src="/omitted-resource"><a href="/omitted-resource">Schedule</a><table><tr><td>10 AM</td></tr></table></article>';
      await chooser.setFiles({
        name: "Schedule.HTML",
        mimeType: "text/html",
        buffer: Buffer.from(article("Schedule")),
      });
      await page.waitForSelector('[data-a="source:0"]');
      await synced(page);
      for (const title of ["Original", "Revised"]) {
        await click("output");
        await page.fill(".screen textarea", article(title));
        await save();
      }
      await page.reload();
      await page.waitForSelector(".detail");
      assert.equal(await page.evaluate(() => task().title), "Publish newsletter");
      await click("section:Results");
      for (const [label, title] of [
        ["Schedule.HTML", "Schedule"],
        ["Version 1", "Original"],
        ["Version 2", "Revised"],
      ]) {
        const summary = page.getByText("Preview HTML · " + label, {
          exact: true,
        });
        await summary.press("Enter");
        const frame = page.locator("vk-artifact iframe");
        await frame.waitFor();
        assert.equal(await frame.getAttribute("sandbox"), "");
        const doc = frame.contentFrame();
        await doc.getByRole("heading", { name: title, exact: true }).waitFor();
        assert.equal(await doc.locator("td").innerText(), "10 AM");
        assert.equal(await doc.locator("p").innerText(), "Saturday & Sunday");
        assert.equal(await doc.locator("script,img,a,iframe,form").count(), 0);
        assert.ok(
          await doc.locator("body").evaluate(() => self.origin === "null"),
        );
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        if (process.env.ARTIFACT_DIR && title === "Revised") {
          await mkdir(process.env.ARTIFACT_DIR, { recursive: true });
          await frame.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: join(process.env.ARTIFACT_DIR, engine + ".png"),
          });
        }
        await summary.press("Space");
        await frame.waitFor({ state: "detached" });
      }
      assert.deepEqual(errors, []);
    },
  );

test("Personal HTML reading view works offline and closes with the task", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ colorScheme: "dark" });
  page.setDefaultTimeout(6000);
  await page.goto(server.url + "/?personal");
  await page.waitForSelector("header");
  await synced(page);
  await page.context().setOffline(true);
  await page.keyboard.press("n");
  await page.fill(".screen [name=title]", "Private schedule");
  await page.click(".screen .primary");
  await synced(page);
  await page.click('[data-a="output"]');
  await page.fill(
    ".screen textarea",
    "<h2>Private schedule</h2><p>Bring &lt;name&gt; tags</p>",
  );
  await page.click(".screen .primary");
  await synced(page);
  await page.getByText("Preview HTML · Version 1").click();
  const frame = page.frameLocator("vk-artifact iframe");
  assert.equal(await frame.locator("p").innerText(), "Bring <name> tags");
  await page.click(".back");
  await page.locator("vk-artifact").waitFor({ state: "detached" });
  assert.equal(page.frames().length, 1);
});
