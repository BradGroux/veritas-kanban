// The Mac app opens the same client as one page with every script inside it.
// Needs `npm ci --ignore-scripts` in mac/.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./support.js";

const mac = fileURLToPath(new URL("../../mac/", import.meta.url));

test("The Mac app's page opens a personal board and its main screens", async (t) => {
  const esbuild = join(mac, "node_modules/.bin/esbuild");
  assert(existsSync(esbuild), "Run npm ci --ignore-scripts in mac first.");
  const dir = await mkdtemp(join(tmpdir(), "veritas-mac-page-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "Personal.html");
  execFileSync(process.execPath, ["script/assemble.mjs", file], { cwd: mac, env: { ...process.env, ESBUILD: esbuild }, stdio: "pipe" });
  const body = await readFile(file);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = "https://personal.veritas.invalid/?personal";
  await page.route("**/*", (route) =>
    route.request().url() === url ? route.fulfill({ contentType: "text/html", body }) : route.abort());
  await page.goto(url);
  await page.waitForSelector("header [data-a=new]").catch(() => {});
  assert.deepEqual(errors, []);
  for (const name of ["My work", "Inbox", "Library", "Reports", "Settings"]) {
    await page.getByRole("button", { name, exact: true }).first().click();
    await page.getByRole("heading", { level: 1, name }).waitFor();
  }
  const logo = page.locator(".sidebar-brand img");
  assert(await logo.evaluate((img) => img.complete && img.naturalWidth > 0));
  assert.deepEqual(errors, []);
});
