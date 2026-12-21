import { webkit } from "playwright";
import test from "node:test";
import assert from "node:assert/strict";
import { launch, start, signup, synced, credentials } from "./support.js";
import { storage } from "../store.js";

for (const engine of process.env.TEST_WEBKIT
  ? ["chrome", "webkit"]
  : ["chrome"])
  for (const personal of [true, false])
    test(
      "Add, change and remove an avatar on a " +
        (personal ? "personal" : "shared") +
        " board in " +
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
        const page = await browser.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        if (personal) {
          await page.goto(server.url + "/?personal");
          await page.waitForSelector("header");
        } else await signup(page, server.url);
        const settings = () => page.evaluate(() => go("settings", 0));
        await settings();
        const initial = await page.locator(".profile .avatar").innerText();
        const name = page.getByPlaceholder("Your name");
        await name.fill("Unsubmitted draft");
        const choose = async (file) => {
          const chooser = page.waitForEvent("filechooser");
          await page.click("#choose-photo");
          await (await chooser).setFiles(file);
        };
        await choose("public/veritas.png");
        const photo = page.locator(".profile-settings img");
        await photo.waitFor();
        await synced(page);
        assert.equal(await name.inputValue(), "Unsubmitted draft");
        const src = await photo.getAttribute("src");
        assert.equal(
          await page.locator(".profile .avatar img").getAttribute("src"),
          src,
        );
        assert.equal(
          await photo.evaluate(async (img) => {
            await img.decode();
            return img.naturalWidth;
          }),
          160,
        );
        let other;
        if (!personal) {
          const db = storage(server.dir);
          t.after(() => db.close());
          const { key } = await db.auth("login", credentials);
          const { code } = db.admin(db.session(key), "invite", {
            label: "Another member",
          });
          const member = await db.auth("join", {
            ...credentials,
            username: "other",
            name: "Another member",
            code,
          });
          other = () => db.read(db.session(member.key));
          assert.equal(other().photos[0], src);
          assert(!other().prefs.avatar);
          assert(!JSON.stringify(other().shared).includes(src));
        }
        await page.reload();
        await page.waitForSelector("header");
        await settings();
        assert.equal(await photo.getAttribute("src"), src);
        assert.notEqual(await name.inputValue(), "Unsubmitted draft");
        await choose({
          name: "bad.png",
          mimeType: "image/png",
          buffer: Buffer.from("no"),
        });
        await page.getByText(/Couldn’t read this photo/).waitFor();
        assert.equal(await photo.getAttribute("src"), src);
        await choose("public/favicon.png");
        await page.waitForFunction(
          (src) => document.querySelector(".profile-settings img")?.src !== src,
          src,
        );
        await synced(page);
        if (other)
          assert.equal(other().photos[0], await photo.getAttribute("src"));
        await page.click("#remove-photo");
        await synced(page);
        await page.reload();
        await page.waitForSelector("header");
        assert.equal(
          await page.locator(".profile .avatar").innerText(),
          initial,
        );
        if (other) assert(!other().photos);
        assert.deepEqual(errors, []);
      },
    );
