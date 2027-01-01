import test from "node:test";
import assert from "node:assert/strict";
import { backupWorkspace, restoreWorkspace } from "../store.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { launch, nativeBackupRoundtrip, start, signup, synced } from "./support.js";
import { portable, prepareTransfer } from "../public/portable.js";
const task = {
  title: "Patch",
  type: 0,
  priority: 2,
  checks: [["Retest", true]],
  bin: "",
  date: "",
  s: 2,
  desc: "PRIVATE",
  owner: 1,
  events: ["PRIVATE"],
  decision:"Approved",briefs:[{kind:"accept",reason:"PRIVATE"}],
  planReceipts:[{id:"PRIVATE"}],planUndos:[{receipt:"PRIVATE"}],workNotes:["PRIVATE"],
};
const original = {
  projects: ["API", "Web"],
  types: ["Development"],
  tasks: [
    { ...task, id: 1, p: 0, links: [{ kind: "dependsOn", target: 2, v: 1 }] },
    { ...task, id: 2, p: 1 },
  ],
};
test("portable export excludes private content and remaps all project and task references", () => {
  assert.throws(() => portable(original, "old", [0], false), /Include/);
  const file = portable(original, "old", [0, 1], false);
  assert.doesNotMatch(JSON.stringify(file), /PRIVATE/);
  const { data, mapped } = prepareTransfer(original, file, "new");
  assert.equal(mapped[0].links[0].target, 4);
  for(const t of mapped)for(const k of ["decision","briefs","planReceipts","planUndos","workNotes"])assert.equal(t[k],undefined);
  assert.equal(mapped[0].s, 0);
  assert.equal(mapped[0].owner, -1);
  assert.throws(() => prepareTransfer(data, file, "new"), /already exists/);
  data.projects[2] = "Changed";
  data.projects[3] = "Other";
  assert.throws(
    () => prepareTransfer(data, file, "new"),
    /Previously imported/,
  );
  assert.throws(() => prepareTransfer(data, file, "old"), /current board/);
  assert.equal(original.tasks.length, 2);
});
test("transfer personal to server and back through the preview with no private draft", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const personal = await browser.newPage(),
    team = await browser.newPage(),
    other = await browser.newPage();
  for (const p of [personal, team, other]) {
    p.setDefaultTimeout(6500);
    p.on("pageerror", (e) => console.error(e.message));
    if (p === team) await signup(p, host.url);
    else {
      await p.goto(host.url + "/?personal");
      await p.waitForSelector("header");
      await synced(p);
    }
  }
  await personal.keyboard.press("n");
  await personal.fill(".screen [name=title]", "Check totals");
  await personal.click(".screen button.primary");
  await synced(personal);
  await personal.evaluate(() => {
    db.draft = "PRIVATE";
    db.tasks[0].desc = "PRIVATE";
    save();
  });
  await synced(personal);
  async function open(p) {
    await p.keyboard.press("Alt+p");
    await p.click(".portable-start");
  }
  async function send(p, index) {
    await open(p);
    await p.click(".issue-import summary");
    await p.check('#choices input[value="' + index + '"]');
    await p.click("#export-plan");
    assert.match(await p.innerText(".issue-import [role=status]"), /Anyone with the file/);
    const dl = p.waitForEvent("download");
    await p.click(".issue-import .primary");
    const buffer = await readFile(await (await dl).path());
    assert.doesNotMatch(buffer.toString(), /PRIVATE/);
    await p.click("#exit-transfer");
    return { name: "work.json", mimeType: "application/json", buffer };
  }
  async function receive(p, file) {
    await open(p);
    await p.click('[aria-controls="transfer-in"]');
    await p.setInputFiles(".issue-import input[type=file]", file);
    await p.waitForSelector(".issue-import .primary:visible");
    assert.equal(await p.evaluate(() => db.tasks.length), 0);
    assert.match(
      await p.innerText(".issue-import [role=status]"),
      p === team ? /Everyone on this board/ : /Only this personal profile/,
    );
    const importedRows = await p.innerText(".issue-import #rows");
    assert.match(importedRows, /Check totals/);
    assert.doesNotMatch(importedRows, /PRIVATE/);
    await p.click("#exit-transfer");
    await open(p);
    await p.click('[aria-controls="transfer-in"]');
    await p.setInputFiles(".issue-import input[type=file]", file);
    await p.click(".issue-import .primary");
    await p.waitForSelector(".issue-import", { state: "detached" });
    await p.reload();
    await p.waitForSelector("header");
    await synced(p);
    assert.deepEqual(
      await p.evaluate(() => db.tasks.map((t) => [t.title, t.desc])),
      [["Check totals", ""]],
    );
  }
  const folder = await mkdtemp(join(tmpdir(), "vk-transfer-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "before.json");
  const restoreNative = process.env.VERITAS_TEST_NATIVE
    ? nativeBackupRoundtrip(process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE, host.dir, file)
    : null;
  if (!restoreNative) backupWorkspace(host.dir, file);
  const before = await other.evaluate(() => browserBoard.backup(session));
  await receive(team, await send(personal, 0));
  await receive(other, await send(team, 1));

  // Roll back into separate destinations. Keep both transferred boards intact.
  const recovered = await browser.newPage();
  recovered.setDefaultTimeout(6500);
  await recovered.goto(host.url + "/?personal");
  await recovered.waitForSelector("header");
  await synced(recovered);
  const copy = await recovered.evaluate(async (before) => {
    const plan = await browserBoard.preview(new Blob([JSON.stringify(before)]), session);
    return plan.restore();
  }, before);
  for (const key of ["shared", "journal", "accounts", "prefs"])
    assert.deepEqual(copy[key], before.state[key]);

  const dest = join(folder, "restored");
  const after = join(folder, "after.json");
  if (restoreNative) restoreNative(dest, after);
  else {
    restoreWorkspace(file, dest);
    backupWorkspace(dest, after);
    const { payload } = JSON.parse(await readFile(after));
    payload.audit = payload.audit.filter((row) => row.action !== "restore");
    assert.deepEqual(payload, JSON.parse(await readFile(file)).payload);
  }
  for (const client of [team, other])
    assert.equal(await client.evaluate(() => db.tasks[0].title), "Check totals");
});

test("Every exported relationship keeps its version and remaps without assigning people", async () => {
  const { edge } = await import("../link-contract.js");
  const { linkKinds } = await import("../public/links.js");
  assert.deepEqual(Object.keys(linkKinds).sort(), ["dependsOn","related","verifies"]);
  for (const kind of Object.keys(linkKinds)) {
    const source = structuredClone(original);
    source.tasks[0].links[0].kind = kind;
    const file = portable(source, "old", [0,1], false);
    const { mapped } = prepareTransfer(original, JSON.parse(JSON.stringify(file)), "new");
    assert.deepEqual(mapped.map(t => t.owner), [-1,-1]);
    assert.deepEqual(mapped[0].links, [{v:1,kind,target:mapped[1].id}]);
    const link = mapped[0].links[0];
    assert.deepEqual(edge.parse(link), link);
    for (const invalid of [{v:2},{v:undefined},{kind:"unknown"},{target:-1},{owner:1}])
      assert.equal(edge.safeParse({...link,...invalid}).success,false);
  }
});

test("Work transfers keep blank and leap dates and reject impossible due dates", () => {
  const file = portable(original, "old", [0, 1], false);
  file.tasks[0].date = "2028-02-29";
  const { mapped } = prepareTransfer(original, file, "new");
  assert.deepEqual(mapped.map((t) => t.date), ["2028-02-29", ""]);
  for (const date of ["2026-02-31", "2026-02-29", "2026-13-01", "0000-01-01", "tomorrow", 0]) {
    file.tasks[0].date = date;
    assert.throws(() => prepareTransfer(original, file, "new"), /intact/);
  }
  assert.deepEqual(original.projects, ["API", "Web"]);
});
