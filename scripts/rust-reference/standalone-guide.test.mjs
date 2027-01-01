import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { credentials, launch, signup, start, submitLogin, synced } from "../../standalone/test/support.js";

async function fixture(t) {
  const binary = process.env.VERITAS_TEST_NATIVE;
  assert.ok(binary && isAbsolute(binary), "Set VERITAS_TEST_NATIVE to the absolute local vk executable.");
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  async function page() {
    const client = await browser.newPage({
      serviceWorkers: "block", viewport: { width: 1180, height: 820 },
    });
    client.setDefaultTimeout(6500);
    await client.route("**/*", (route) => new URL(route.request().url()).origin === host.url
      ? route.continue()
      : route.abort());
    return client;
  }
  return { binary, host, page };
}

function button(page, name) {
  return page.getByRole("button", { name, exact: true });
}

test("stale review keeps a downloadable copy and does not approve changed work", async (t) => {
  const { host, page } = await fixture(t);
  const owner = await page();
  const reviewing = await page();
  await signup(owner, host.url);
  await owner.locator("header [data-a=new]").click();
  await owner.fill(".screen [name=title]", "Update the checkout");
  await owner.locator(".screen .primary").click();
  await synced(owner);
  await owner.evaluate(() => { openTask(1); switchSection("Results"); });
  await owner.locator('[data-a="output"]').first().click();
  await owner.locator(".screen textarea").fill("Checkout returns one receipt.");
  await owner.locator(".screen .primary").click();
  await synced(owner);
  await owner.locator('[data-a="review"]').first().click();
  await synced(owner);

  await reviewing.goto(host.url);
  await submitLogin(reviewing, credentials.username);
  await reviewing.evaluate(() => { openTask(1); switchSection("Results"); });
  await reviewing.locator('[data-a="approve"]').first().click();
  await reviewing.locator(".screen textarea").fill("Reviewed the original checkout.");
  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  let held = false;
  await reviewing.route("**/api/save", async (route) => {
    const attempted = route.request().postDataJSON();
    if (!held && attempted.data.tasks[0].decision === "Approved") {
      held = true;
      captured.resolve();
      await release.promise;
    }
    await route.continue();
  });
  const stale = reviewing.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/save" && response.status() === 409);
  await button(reviewing, "Approve").click();
  await Promise.race([
    captured.promise,
    stale.then(() => assert.fail("The approval was not held before the competing edit.")),
  ]);
  try {
    await owner.evaluate(async () => {
      const state = await api("state");
      const data = { ...state.prefs, ...state.shared };
      data.tasks[0].title = "Update the checkout for annual billing";
      await api("save", {
        data, name: db.people[me], mutation: crypto.randomUUID(),
        revision: state.revision, version: state.version,
      });
    });
  } finally {
    release.resolve();
  }
  await stale;
  const warning = reviewing.locator("dialog[data-save-failure]");
  await warning.getByText(/changed during review.*latest work.*new decision/).waitFor();
  assert.equal(await button(warning, "Apply selected edits").count(), 0);
  const [download] = await Promise.all([
    reviewing.waitForEvent("download"),
    button(warning, "Download my copy").click(),
  ]);
  const copy = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(copy.content.tasks[0].title, "Update the checkout");
  assert.equal(copy.content.tasks[0].decision, "Approved");
  await button(warning, "Reload").click();
  await reviewing.waitForFunction(() =>
    typeof db !== "undefined" && db?.tasks[0]?.title === "Update the checkout for annual billing");
  const current = await reviewing.evaluate(() => db.tasks[0]);
  assert.equal(current.s, 2);
  assert.notEqual(current.decision, "Approved");
});

test("transfer projects from a personal board to a shared workspace through review and reload", async (t) => {
  const { binary, host, page } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), "vk-guide-transfer-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = await page();
  const destination = await page();
  await source.goto(host.url + "/?personal");
  await source.waitForSelector("header");
  await synced(source);
  await source.evaluate(() => {
    db.projects = ["Launch pricing", "Checkout rollout"];
    const common = { type: 0, owner: 0, reviewer: -1, s: 0, minutes: 0, date: "", bin: "", checks: [], events: [] };
    db.tasks = [
      { ...common, id: 1, p: 0, title: "Publish pricing", s: 2, date: "2027-05-07",
        priority: 1, checks: [["Verify the price", true]], desc: "Private example description",
        output: "Original evidence", events: [[0, "Drafted pricing", now(), "activity"]],
        links: [{ v: 1, kind: "dependsOn", target: 2 }] },
      { ...common, id: 2, p: 1, title: "Update the checkout", bin: "backlog" },
    ];
    save();
  });
  await synced(source);
  await signup(destination, host.url);
  await destination.locator("header [data-a=new]").click();
  await destination.fill(".screen [name=title]", "Keep the destination task");
  await destination.locator(".screen .primary").click();
  await synced(destination);

  await button(source, "Settings").click();
  await button(source, "Backups").click();
  const [backup] = await Promise.all([
    source.waitForEvent("download"),
    button(source, "Download personal backup").click(),
  ]);
  const snapshot = JSON.parse(await readFile(await backup.path(), "utf8"));
  assert.equal(snapshot.state.shared.tasks.length, 2);
  const archive = join(directory, "destination.vknative");
  execFileSync(binary, ["backup", archive], {
    env: { PATH: process.env.PATH, VERITAS_DATA: host.dir }, timeout: 8000,
  });
  execFileSync(binary, ["verify", archive], { env: { PATH: process.env.PATH }, timeout: 8000 });

  const openTransfer = async (client) => {
    await client.locator(".project-label[data-a=projects]").click();
    await button(client, "Transfer work").click();
    return client.getByRole("dialog", { name: "Transfer work" });
  };
  const exporting = await openTransfer(source);
  assert.equal(await exporting.getByLabel("Include task descriptions").isChecked(), false);
  await exporting.getByLabel("Launch pricing").check();
  await button(exporting, "Preview export").click();
  await exporting.getByRole("alert").getByText(/Include every project referenced/).waitFor();
  await exporting.getByLabel("Checkout rollout").check();
  await button(exporting, "Preview export").click();
  const [download] = await Promise.all([
    source.waitForEvent("download"),
    button(exporting, "Download work transfer").click(),
  ]);
  const file = await readFile(await download.path());
  const portable = JSON.parse(file);
  assert.deepEqual(portable.projects, ["Launch pricing", "Checkout rollout"]);
  assert.ok(portable.source);
  assert.deepEqual(portable.tasks.map(({ description }) => description), ["", ""]);
  assert.doesNotMatch(file.toString(), /Private example description|Original evidence|Drafted pricing/);
  assert.deepEqual(portable.tasks[0].links, [{ v: 1, kind: "dependsOn", target: 2 }]);

  const before = await destination.evaluate(() => api("state"));
  assert.equal(before.shared.tasks.length, 1);
  const original = before.shared.tasks[0];
  assert.equal(original.id, 1);
  assert.equal(original.title, "Keep the destination task");
  const preview = async () => {
    const panel = await openTransfer(destination);
    await button(panel, "Import").click();
    await panel.locator("input[type=file]").setInputFiles({
      name: "VERITAS-work.json", mimeType: "application/json", buffer: file,
    });
    return panel;
  };
  let importing = await preview();
  await importing.getByText(/Everyone on this board can see the copy/).waitFor();
  await button(importing, "Cancel").click();
  assert.equal((await destination.evaluate(() => api("state"))).revision, before.revision);

  importing = await preview();
  await button(importing, "Import into new projects").click();
  await importing.waitFor({ state: "hidden" });
  await destination.reload();
  await destination.waitForSelector("header");
  await synced(destination);
  const after = await destination.evaluate(() => api("state"));
  assert.deepEqual(after.shared.projects.slice(-2), ["Imported · Launch pricing", "Imported · Checkout rollout"]);
  const [existing, price, checkout] = after.shared.tasks;
  assert.equal(after.shared.tasks.length, 3);
  assert.deepEqual(existing, original);
  assert.equal(price.title, "Publish pricing");
  assert.equal(checkout.title, "Update the checkout");
  assert.notEqual(price.id, portable.tasks[0].id);
  assert.notEqual(checkout.id, portable.tasks[1].id);
  assert.equal(price.s, 0);
  assert.equal(price.owner, -1);
  assert.equal(price.output, "");
  assert.deepEqual(price.checks, [["Verify the price", true]]);
  assert.equal(price.priority, 1);
  assert.equal(price.date, "2027-05-07");
  assert.deepEqual(price.links, [{ v: 1, kind: "dependsOn", target: checkout.id }]);
  assert.notEqual(price.links[0].target, portable.tasks[0].links[0].target);
  assert.equal(checkout.bin, "backlog");
  assert.equal((await source.evaluate(() => api("state"))).shared.tasks[0].output, "Original evidence");

  importing = await preview();
  await importing.getByRole("alert").getByText(/Project already exists/).waitFor();
  assert.equal(await button(importing, "Import into new projects").count(), 0);
  assert.equal((await destination.evaluate(() => api("state"))).revision, after.revision);
});
