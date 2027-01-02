import { browserFor } from "./browser-fixture.js";
import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { attachSelected, planMigration, reconciliation } from "../public/migrate.js";
import { nativeBackupRoundtrip, start, signup, synced, openBoard } from "./support.js";
import { backupWorkspace, restoreWorkspace, verifyWorkspaceBackup } from "../store.js";
const board = { projects: ["Private"], types: ["Work"], order: [0], tasks: [] };
function row(id, details = {}, storage_state = "active") {
  const base = {
    id: "task_" + id,
    title: "Fix " + id,
    project: "Shop",
    priority: "high",
    type: "bug",
    status: "todo",
  };
  return {
    ...base,
    workspace_id: "local",
    storage_state,
    deleted_at: null,
    task_json: JSON.stringify({
      ...base,
      description: "Check title",
      ...details,
    }),
  };
}
const rows = [
  row(1, {
    blockedBy: ["task_2"],
    assignee: "legacy-owner",
    agent: "custom-launch-provider",
    comments: [{ author: "Sam", text: "Reproduced", timestamp: "2026-12-10" }],
    subtasks: [{ title: "Test", completed: true }],
    timeTracking: { totalSeconds: 121 },
    attachments: [
      {
        filename: "att_1_note.txt",
        originalName: "note.txt",
        size: 3,
        validationStatus: "valid",
        retentionStatus: "active",
        sha256: createHash("sha256").update("abc").digest("hex"),
      },
    ],
    attempt: { secret: "EXCLUDED" },
  }),
  row(2, {}, "backlog"),
  row(3, {}, "archived"),
  { ...row(4), deleted_at: "yesterday" },
];
const raw = JSON.stringify(rows);
test("conversion preserves source, records exceptions and rejects collisions or broken dependencies", () => {
  const plan = planMigration(board, raw);
  const { data, tasks, report } = plan;
  assert.deepEqual(reconciliation({...plan, tasksById:new Map(tasks.map(t=>[t.legacyId,t])), selected: new Set()}, "committed", 2).rows[0].dependencies, ["VK-" + tasks[0].links[0].target]);
  assert.equal(board.tasks.length, 0);
  assert.equal(tasks.length, 3);
  assert.equal(report.length, 4);
  assert.deepEqual(report[0].backupFields, ["assignee", "agent", "attachments", "attempt", "timeTracking.totalSeconds"]);
  assert.ok(!JSON.stringify(data).includes("EXCLUDED"));
  assert.deepEqual(
    tasks.map((t) => t.bin),
    ["", "backlog", "archive"],
  );
  assert.equal(tasks[0].minutes, 2);
  assert.equal(tasks[0].links[0].target, tasks[1].id);
  assert.deepEqual(data.order, [0, 1]);
  assert.throws(() => planMigration(data, raw), /Already imported/);
  for (const input of [
    [row(1), row(1)],
    [rows[0]],
    [rows[0], row(2, { blockedBy: ["task_1"] })],
    [row(1), { ...row(2), workspace_id: "another" }],
    [{ ...row(1), title: "different" }],
  ])
    assert.throws(() => planMigration(board, JSON.stringify(input)));
});
async function checkReplacementAndRestore(
  t,
  browser,
  host,
  { personal, request, destination, folder, original, restoreNative },
) {
  const file = join(folder, "original.json");
  const other = await browser.newPage();
  if (personal) {
    await other.goto(host.url + "/?personal");
    await other.waitForSelector("header");
    await synced(other);
    await assert.rejects(
      other.evaluate((update) => browserBoard.api("save", update), request),
      /board changed/,
    );
    await other.evaluate(async (text) => {
      const plan = await browserBoard.preview(new Blob([text]), session);
      await plan.restore();
    }, original.toString());
    const restored = await other.evaluate(() => api("state"));
    assert.deepEqual(restored.shared, JSON.parse(original).state.shared);
    assert.notEqual(restored.workspace, destination);
  } else {
    const replacement = await start();
    t.after(() => replacement.close());
    await signup(other, replacement.url);
    const rejected = await other.evaluate(
      async ({ workspace, data }) => {
        const response = await fetch("/api/save", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Veritas-Workspace": workspace,
            "X-Veritas-User": session.accounts[me].id,
          },
          body: JSON.stringify(data),
        });
        return [response.status, (await response.json()).error];
      },
      { workspace: destination, data: request },
    );
    assert.deepEqual(rejected, [404, "Unknown workspace."]);
    assert.equal(
      await other.evaluate(
        async () => (await api("state")).shared.tasks.length,
      ),
      0,
    );
    const dest = join(folder, "restored");
    const copy = join(folder, "copy.json");
    if (restoreNative) restoreNative(dest, copy);
    else {
      restoreWorkspace(file, dest);
      backupWorkspace(dest, copy);
      const payload = JSON.parse(readFileSync(copy)).payload;
      payload.audit = payload.audit.filter((row) => row.action !== "restore");
      assert.deepEqual(payload, JSON.parse(original).payload);
    }
  }
}
for (const personal of [true, false])
  test(
    "6.4 migration preview, cancellation and reload " +
      (personal ? "personal" : "server"),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage();
      page.setDefaultTimeout(4500);
      page.on("pageerror", (e) => console.error(e));
      await openBoard(page, host.url, personal);
      const identity = () => page.evaluate(() => ({
        accounts: db.accounts.map(({id, role}) => [id, role]),
        people: db.people,
        defaultAgent: db.defaultAgent,
        theme: db.dark,
      }));
      const initial = await identity();
      async function preview() {
        await page.keyboard.press("Alt+p");
        await page.click(".migrate-start");
        await selectReport(page, raw);
        await page.setInputFiles(".issue-import [name=file]", {
          name: "tasks.json",
          mimeType: "application/json",
          buffer: Buffer.from(raw),
        });
        await page.waitForFunction(
          () =>
            document.querySelector(".issue-import textarea").value.length > 0,
        );
        await page.setInputFiles(".issue-import [name=attachments]", {
          name: "att_1_note.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("abc"),
        });
        await page.click("#preview-import");
      }
      await preview();
      await page.waitForSelector("#apply-import:visible");
      assert.match(await page.innerText("#summary"), /1 of 1 attachment selected · 1 new project · 3 tasks · 1 deleted row skipped/);
      const previewRow = await page.locator("#rows p").first().innerText();
      assert.match(previewRow, /Type: bug → bug · Priority: high → High/);
      assert.match(previewRow, /Tracked time: 121 s → 2 min · 1 s left in the backup only/);
      async function report(phase) {
        const download = page.waitForEvent("download");
        await page.click("#download-map");
        const raw = await readFile(await (await download).path(), "utf8");
        assert.doesNotMatch(raw, /Reproduced|EXCLUDED|YWJj/);
        const map = JSON.parse(raw);
        assert.equal(map.phase, phase);
        checkConversions(map.rows);
        assert.equal(map.rows[0].attachments[0].disposition, "selected");
        assert.deepEqual(map.rows[0].dependencies, ["VK-2"]);
        assert.match(map.rows[3].disposition, /Deleted/);
        return map;
      }
      assert.equal(await page.isDisabled("#apply-import"), true);
      const before = await report("preview");
      const expectedRows = disposition => before.rows.map(row =>
        row.target ? { ...row, disposition } : row,
      );
      assert.equal(before.committedRevision, null);
      await page.click("#cancel-import");
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await preview();
      const folder = mkdtempSync(join(tmpdir(), "vk-migration-"));
      t.after(() => rmSync(folder, { recursive: true, force: true }));
      const file = join(folder, "original.json");
      let restoreNative;
      if (personal) {
        const backup = await page.evaluate(() => browserBoard.backup(session));
        writeFileSync(file, JSON.stringify(backup), { mode: 0o600 });
      } else if (process.env.VERITAS_TEST_NATIVE) {
        restoreNative = nativeBackupRoundtrip(process.env.VERITAS_TEST_CLI || process.env.VERITAS_TEST_NATIVE, host.dir, file);
      } else {
        backupWorkspace(host.dir, file);
        verifyWorkspaceBackup(file);
      }
      const original = readFileSync(file);
      await page.check("#backup-ready");
      const requests = [];
      // First interrupt before commit, then lose the acknowledgement of the retry.
      if (personal) {
        await page.evaluate(() => {
          const put = IDBObjectStore.prototype.put;
          IDBObjectStore.prototype.put = function (value, key) {
            const request = put.call(this, value, key);
            if (key === "personal" && value.shared?.tasks?.length === 3) {
              IDBObjectStore.prototype.put = put;
              this.transaction.abort();
            }
            return request;
          };
          const send = browserBoard.api;
          window.saves = [];
          browserBoard.api = async (path, update) => {
            if (path !== "save") return send(path, update);
            window.saves.push(structuredClone(update));
            const response = await send(path, update);
            if (window.saves.length === 2) throw Error("Lost response");
            return response;
          };
        });
      } else {
        await page.route("**/api/save", async (route) => {
          requests.push(route.request().postDataJSON());
          if (requests.length === 1) return route.abort();
          if (requests.length === 2) {
            const response = await route.fetch();
            assert.ok(response.ok());
            return route.abort();
          }
          await route.continue();
        });
      }
      for (const count of [0, 3]) {
        await page.click("#apply-import");
        await page.getByText("Save unconfirmed.", { exact: false }).waitFor();
        const uncertain = await report("unconfirmed");
        assert.equal(uncertain.committedRevision, null);
        assert.deepEqual(uncertain.rows, expectedRows("unconfirmed"));
        const persisted = await page.evaluate(() => api("state"));
        assert.equal(persisted.shared.tasks.length, count);
        assert.equal(
          persisted.revision,
          before.baseRevision + Number(count > 0),
        );
        assert.equal(await page.innerText("#apply-import"), "Retry");
      }
      await page.click("#apply-import");
      await page.waitForFunction(
        () =>
          document.querySelector("#cancel-import").textContent === "Done" ||
          document.querySelector(".issue-import [role=alert]").textContent,
      );
      assert.equal(await page.innerText(".issue-import [role=alert]"), "");
      const after = await report("committed");
      assert.equal(after.committedRevision, before.baseRevision + 1);
      assert.deepEqual(after.rows, expectedRows("imported"));
      const saves = personal
        ? await page.evaluate(() => window.saves)
        : requests;
      assert.equal(saves.length, 3);
      assert.deepEqual(saves[1], saves[0]);
      assert.deepEqual(saves[2], saves[0]);
      assert.equal(after.destination, before.destination);
      // A new mutation with the stale preview cannot replace the committed state.
      const conflict = await page.evaluate(async (request) => {
        try {
          await api("save", { ...request, mutation: crypto.randomUUID() });
          return null;
        } catch (error) {
          return error.status;
        }
      }, saves[0]);
      assert.equal(conflict, 409);
      assert.equal(
        await page.evaluate(async () => (await api("state")).revision),
        after.committedRevision,
      );
      assert.deepEqual(readFileSync(file), original);
      await checkReplacementAndRestore(t, browser, host, {
        personal,
        request: saves[0],
        destination: before.destination,
        folder,
        original,
        restoreNative,
      });
      assert.deepEqual(readFileSync(file), original);
      await page.click("#cancel-import");
      await page.reload();
      await page.waitForSelector("header");
      await synced(page);
      const tasks = await page.evaluate(() => db.tasks);
      assert.equal(tasks.length, 3);
      assert.deepEqual(await identity(), initial);
      assert.ok(tasks.every(t => t.owner === -1 && t.reviewer === -1 && !t.watchers?.length && !t.executor));
      assert.doesNotMatch(JSON.stringify(tasks), /legacy-owner|custom-launch-provider/);
      assert.match(tasks[0].desc, /Reproduced/);
      assert.deepEqual(tasks[0].sources, [{ name: "note.txt", bytes: "YWJj" }]);
      assert.equal(tasks[0].legacyId, "task_1");
      assert.equal(tasks[0].links[0].target, 2);
      await preview();
      assert.match(
        await page.innerText(".issue-import [role=alert]"),
        /Already imported/,
      );
    },
  );
import { inspectBundle, tables } from "../migration-check.js";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("format 3 rehearsal reads every exported table, rejects count drift and does not change files", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "vk64-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const root = join(folder, "data", "sqlite");
  mkdirSync(root, { recursive: true });
  const manifest = {
    formatVersion: 3,
    scope: { type: "workspace", workspaceId: "local" },
    tables: {},
  };
  for (const name of tables) {
    const items = name === "tasks" ? rows : [];
    manifest.tables[name] = items.length;
    writeFileSync(join(root, name + ".json"), JSON.stringify(items));
  }
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  const result = inspectBundle(folder);
  assert.equal(Object.keys(result.inventory).length, 40);
  assert.equal(result.tasks, 3);
  assert.equal(
    result.inventory.tasks.records[3].disposition,
    "deleted, archive only",
  );
  assert.ok(result.inventory.tasks.records[0].taskFields.includes("attempt"));
  assert.ok(!JSON.stringify(result).includes("EXCLUDED"));
  assert.equal(result.workspaceExclusions.length, 6);
  assert.equal(result.attachmentMetadata, 1);
  assert.equal(result.filesVerified, false);
  assert.deepEqual(result, inspectBundle(folder));
  const roles = ["owner", "admin", "member", "reviewer", "read-only", "agent"];
  const memberships = roles.flatMap(role => ["active", "disabled"].map(status => ({
    workspace_id: "local", role, status, user_id: "legacy-" + role + "-" + status,
  })));
  const configs = ["custom-launch-provider", "custom-review-provider"].map(key => ({
    key, document_json: JSON.stringify({ provider: key, enabled: true }),
  }));
  manifest.scope = { type: "database" };
  const fixtures = { workspace_memberships: memberships, app_config_documents: configs };
  for (const [name, values] of Object.entries(fixtures)) {
    manifest.tables[name] = values.length;
    writeFileSync(join(root, name + ".json"), JSON.stringify(values));
  }
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
  const full = inspectBundle(folder);
  assert.doesNotMatch(JSON.stringify(full), /legacy-owner|custom-launch-provider|custom-review-provider/);
  for (const [name, values] of Object.entries(fixtures)) {
    const inventory = full.inventory[name];
    assert.equal(inventory.records.length, values.length);
    assert.ok(inventory.records.every(r => r.disposition === "archive and reconcile"));
    assert.equal(inventory.sha256, createHash("sha256").update(JSON.stringify(values)).digest("hex"));
    assert.deepEqual(JSON.parse(readFileSync(join(root, name + ".json"), "utf8")), values);
  }
  writeFileSync(join(root, "work_product_versions.json"), "[{}]");
  assert.throws(() => inspectBundle(folder), /count mismatch/);
});

test("attachment preview rejects unsafe or ambiguous selections without partial copies", async () => {
  const file = new File(["abc"], "att_1_note.txt");
  for (const patch of [
    { sha256: null },
    { validationStatus: "quarantined" },
    { retentionStatus: "deleted" },
    { originalName: "../note" },
  ]) {
    const plan = planMigration(board, raw);
    Object.assign(plan.attachments[0].metadata, patch);
    await assert.rejects(attachSelected(plan, [file]));
  }
  const plan = planMigration(board, raw);
  await assert.rejects(
    attachSelected(plan, [new File(["bad"], file.name)]),
    /checksum/,
  );
  await assert.rejects(attachSelected(plan, [file, file]));
  assert.equal(plan.tasks[0].sources, undefined);
  const big = new File([new Uint8Array(262145)], file.name);
  plan.attachments[0].metadata.size = big.size;
  await assert.rejects(attachSelected(plan, [big]));
  plan.attachments.push(plan.attachments[0]);
  await assert.rejects(attachSelected(plan, [file]), /Ambiguous/);
  await attachSelected(plan, []);
  assert.equal(plan.tasks[0].sources, undefined);
});

test("oversized linked projects stay together and import only with enough capacity", async (t) => {
  const a = row(10, {
    description: "é".repeat(4200000),
    blockedBy: ["task_11"],
  });
  const b = row(11, { project: "API" });
  b.project = "API";
  const buffer = Buffer.from(JSON.stringify([a, b]));
  const browser = await browserFor(t);
  for (const size of [8, 12]) {
    const host = await start(
      size === 8 ? {} : { VERITAS_SAVE_MIB: String(size) },
    );
    t.after(() => host.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await signup(page, host.url);
    await page.keyboard.press("Alt+p");
    await page.click(".migrate-start");
    await selectReport(page, buffer);
    await page.setInputFiles(".issue-import [name=file]", {
      name: "tasks.json",
      mimeType: "application/json",
      buffer,
    });
    await page.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length > 0,
    );
    await page.click("#preview-import");
    await page.waitForSelector("#download-map:visible");
    assert.equal(await page.isVisible("#apply-import"), size > 8);
    if (size === 8) {
      assert.match(
        await page.innerText(".issue-import [role=alert]"),
        /Over the save limit/,
      );
      assert.equal(
        await page.evaluate(
          async () => (await api("state")).shared.tasks.length,
        ),
        0,
      );
    } else {
      await page.check("#backup-ready");
      await page.click("#apply-import");
      await page
        .locator("#cancel-import")
        .filter({ hasText: "Done" })
        .waitFor();
      await page.reload();
      await page.waitForSelector("header");
      await synced(page);
      const result = await page.evaluate(() =>
        db.tasks.map((t) => [t.p, t.links?.[0]?.target ?? null, t.desc.length]),
      );
      assert.equal(result.length, 2);
      assert.notEqual(result[0][0], result[1][0]);
      assert.equal(result[0][1], 2);
      assert.ok(result[0][2] > 4200000);
    }
    await page.context().close();
  }
});

for (const personal of [true,false]) test("recover missing migration confirmation after closing " + (personal?"personal":"server")+" board", async t=>{
 const host=await start();
 t.after(()=>host.close());
 const browser = await browserFor(t);
 const page=await browser.newPage();
 if(personal){
   await page.goto(host.url+"/?personal");
   await page.waitForSelector("header");
   await synced(page);
 }else await signup(page,host.url);
 page.setDefaultTimeout(8000);
 const open=async()=>{
   await page.keyboard.press("Alt+p");
   await page.click(".migrate-start");
 };
 await open();
 await selectReport(page, raw);
 await page.setInputFiles(".issue-import [name=file]",{name:"tasks.json",mimeType:"application/json",buffer:Buffer.from(raw)});
 await page.waitForFunction(()=>document.querySelector(".issue-import textarea").value.length>0);
 await page.click("#preview-import");
 await page.check("#backup-ready");
 if(personal)await page.evaluate(()=>{
   const send=browserBoard.api;
   browserBoard.api=async(path,update)=>{
     const result=await send(path,update);
     if(path==="save")throw Error("No acknowledgement");
     return result;
   };
 });
 else await page.route("**/api/save",async route=>{const saved=await route.fetch();assert.ok(saved.ok());return route.abort()},{times:1});
 await page.click("#apply-import");
 await page.getByText("Save unconfirmed.",{exact:false}).waitFor();
 await page.reload();
 await page.waitForSelector("header");
 await synced(page);
 await open();
 await page.locator("#past summary").click();
 await page.getByRole("button",{name:"Check receipt"}).click();
 const download=page.waitForEvent("download");
 await page.getByRole("button",{name:"Download private record"}).click();
 const record=JSON.parse(readFileSync(await (await download).path(),"utf8"));
 assert.equal(record.phase,"committed");
 assert.equal(record.committedRevision,record.baseRevision+1);
 assert.equal(record.rows.filter(r=>r.disposition==="imported").length,3);
 assert.equal(record.rows.length,4);
 assert.ok(!JSON.stringify(record).includes("EXCLUDED"));
 assert.equal(await page.evaluate(()=>db.tasks.length),3);
});

test('migration retry checks each existing task once and stops on either ID conflict', async () => {
  const { observed } = await import('../public/migration-receipts.js');
  const record = {
    destination: 'desk', owner: 'owner', phase: 'unconfirmed', baseRevision: 3, accountVersion: 1,
    rows: [{ source: 'task_1', target: null }, { source: 'task_2', target: 'VK-2' },
      { source: 'task_3', target: 'VK-3' }],
  };
  let reads = 0;
  const tasks = [{ get id() { reads++; return 1; }, legacyId: 'task_1' }];
  const state = {
    workspace: 'desk', revision: 3, version: 1, slot: 0,
    accounts: [{ id: 'owner', role: 'owner' }], shared: { tasks },
  };
  assert.equal(observed(record, state, null), 'retry');
  assert.equal(reads, 1);
  tasks.push({ id: 4, legacyId: 'task_3' });
  assert.equal(observed(record, state, null), 'review');
  tasks[1] = { id: 3 };
  assert.equal(observed(record, state, null), 'review');
});

test("same-name destination swaps, partial results and changed files stop migration recovery", async()=>{
 const {prepareRecord,observed,retryRecord}=await import("../public/migration-receipts.js");
 const request={mutation:crypto.randomUUID(),revision:3,version:1,name:"Same name",data:{tasks:[{id:1,legacyId:"task_1"}]}};
 const state={workspace:"destination",revision:3,version:1,accounts:[{id:"owner",role:"owner"}],slot:0,shared:{tasks:[]}};
 const plan={destination:state.workspace,workspace:"source",backupId:"a".repeat(64)};
 const report={rows:[{source:"task_1",target:"VK-1"}]};
 const record=await prepareRecord(plan,request,raw,"owner",report);
 assert.equal(observed(record,state,null),"retry");
 assert.equal(observed(record,{...state,workspace:"swap"},null),"review");
 assert.equal(observed(record,{...state,revision:4},{revision:4}),"review");
 assert.equal(observed(record,{...state,shared:request.data},null),"review");
 assert.equal(observed(record,{...state,revision:4,shared:request.data},{revision:4}),"committed");
 assert.equal(observed(record,{...state,accounts:[{id:"new",role:"owner"}]},null),"review");
 const again=await prepareRecord(plan,{...request,mutation:crypto.randomUUID()},raw,"owner",report);
 assert.equal(retryRecord([record],again).mutation,record.mutation);
 const changed=await prepareRecord(plan,request,raw+" ","owner",report);
 assert.throws(()=>retryRecord([record],changed),/earlier import/);
 assert.equal(retryRecord([{...record,phase:"stopped"}],changed),undefined);
});

for (const dark of [false,true]) for (const stop of [false, true])
  for (const personal of [true, false])
    test(
      (stop
        ? 'stop an interrupted migration before starting over on '
        : 'resume interrupted migration with the same operation on ') +
        (personal ? 'personal' : 'server') +
        (dark ? ' board dark' : ' board light'),
      async (t) => {
        const host = await start();
        t.after(() => host.close());
        const browser = await browserFor(t);
        const page = await browser.newPage();
        if (personal) {
          await page.goto(host.url + '/?personal');
          await page.waitForSelector('header');
          await synced(page);
        } else await signup(page, host.url);
        page.setDefaultTimeout(8000);

        await page.evaluate(dark => { if (isDark(db) !== dark) action('theme'); }, dark);
        await synced(page);
        const open = async () => {
          await page.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
          await page.keyboard.press('Alt+p');
          await page.click('.migrate-start');
        };
        const reload = async () => {
          await page.reload();
          await page.waitForSelector('header');
          await synced(page);
        };
        const records = () =>
          page.evaluate(async () => {
            const { readRecords } = await import('/migration-receipts.js');
            return readRecords(session.workspace, session.accounts[me].id);
          });
        async function attempt(fail, changed = false) {
          await open();
          await selectReport(page, raw, changed);
          await page.setInputFiles('.issue-import [name=file]', {
            name: 'tasks.json',
            mimeType: 'application/json',
            buffer: Buffer.from(raw),
          });
          await page.waitForFunction(
            () => document.querySelector('.issue-import textarea').value.length > 0
          );
          await page.click('#preview-import');
          await page.check('#backup-ready');
          if (changed) {
            await page.click('#apply-import');
            await page.getByText(/An earlier import covers these tasks/).waitFor();
            assert.equal(await page.evaluate(() => db.tasks.length), 0);
            await reload();
            return;
          }
          if (fail) {
            if (personal)
              await page.evaluate(() => {
                const send = browserBoard.api;
                browserBoard.api = async (path, update) => {
                  if (path === 'save') throw Error('Offline before send');
                  return send(path, update);
                };
              });
            else await page.route('**/api/save', (r) => r.abort(), { times: 1 });
          }
          await page.click('#apply-import');
          if (fail) {
            await page.waitForFunction(
              () => document.querySelector('.issue-import [role=alert]')?.textContent
            );
            assert.match(await page.innerText('.issue-import [role=alert]'), /Save unconfirmed/);
          } else await page.getByText('Download import report', { exact: true }).waitFor();
          await reload();
        }
        await attempt(true);
        const original = await records();
        assert.equal(original.length, 1);
        assert.match(original[0].backupId, /^[a-f0-9]{64}$/);
        await attempt(false, true);
        assert.deepEqual(await records(),original);
        for (let round = 0; round < 2; round++) {
          await attempt(true);
          const again = await records();
          assert.equal(again.length, 1);
          assert.ok(again[0].mutation === original[0].mutation);
          assert.equal(await page.evaluate(() => db.tasks.length), 0);
        }
        if (!stop) {
          await attempt(false);
          assert.equal(await page.evaluate(() => db.tasks.length), 3);
          const final = await records();
          assert.equal(final.length, 1);
          assert.equal(final[0].phase, 'committed');
          assert.ok(final[0].mutation === original[0].mutation);
          return;
        }
        await open();
        await page.click('#past summary');
        await page.getByText('Check receipt', { exact: true }).click();
        await page.waitForSelector('[data-end-retry]');
        async function loseReceipt() {
          if (personal) {
            await page.evaluate(() => {
              const send = browserBoard.api;
              browserBoard.api = async (path, update) => {
                if (path === 'migration-receipt') {
                  browserBoard.api = send;
                  throw Error('Offline');
                }
                return send(path, update);
              };
            });
          } else await page.route('**/api/migration-receipt', (r) => r.abort(), { times: 1 });
        }
        const check = page.getByRole('button', { name: 'Check receipt' });
        for (const action of [check, page.locator('[data-end-retry]')]) {
          await loseReceipt();
          await action.click();
          await page.getByText(/Receipt unavailable|Could not verify the original state/).waitFor();
          assert.equal(await page.locator('[data-end-retry]').count(), 0);
          assert.deepEqual(await records(), original);
          await check.click();
          await page.waitForSelector('[data-end-retry]');
        }
        await page.click('[data-end-retry]');
        await page.getByText('Retry stopped.', { exact: false }).waitFor();
        await reload();
        await attempt(false);
        assert.equal(await page.evaluate(() => db.tasks.length), 3);
        const saved = await records();
        assert.equal(saved.length, 2);
        assert.ok(saved.some((e) => e.phase === 'stopped' && e.mutation === original[0].mutation));
        assert.ok(
          saved.some((e) => e.phase === 'committed' && e.mutation !== original[0].mutation)
        );
        assert.ok(saved.every((e) => /Restore unverified/.test(e.backup)));
        await open();
        await page.click('#past summary');
        const text = await page.innerText('#past');
        assert.ok(text.includes('stopped') && text.includes('committed'));
      }
    );

test('migration selection preserves array positions and rejects altered file bytes', async () => {
  const { prepareRecord } = await import('../public/migration-receipts.js');
  const key = async (data) =>
    (
      await prepareRecord(
        { workspace: 's', destination: 'd', backupId:'b'.repeat(64) },
        { revision: 2, version: 1, data },
        raw,
        'owner',
        { rows: [] }
      )
    ).selection;
  const first = { id: 1, files: [{ name: 'a', bytes: 'YQ==' }] };
  const second = { id: 2 };
  const original = await key({ tasks: [first, second] });
  assert.equal(
    original,
    await key({ tasks: [{ files: [{ bytes: 'YQ==', name: 'a' }], id: 1 }, second] })
  );
  assert.notEqual(original, await key({ tasks: [second, first] }));
  assert.notEqual(
    original,
    await key({ tasks: [{ ...first, files: [{ name: 'a', bytes: 'Yg==' }] }, second] })
  );
});

function inventoryFor(bytes) {
  const inventory = Object.fromEntries(tables.map(name => [name, {
    rows: name === 'tasks' ? JSON.parse(bytes).length : 0,
    sha256: createHash('sha256').update(name === 'tasks' ? bytes : '[]').digest('hex'),
  }]));
  return {workspace:'local',inventory};
}
async function selectReport(page, bytes, changed = false) {
  const report = inventoryFor(bytes);
  if (changed) report.inventory.users.sha256 = createHash('sha256').update('[ ]').digest('hex');
  await page.setInputFiles('.issue-import [name=inventory]', {
    name:'rehearsal.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(report))
  });
}

test('backup identity binds every table and refuses incomplete or unrelated inventories', async () => {
  const {backupIdentity,prepareRecord,retryRecord} = await import('../public/migration-receipts.js');
  const report = inventoryFor(raw);
  const hash = report.inventory.tasks.sha256;
  const identify = (input) => backupIdentity(input, 'local', hash, rows.length);
  const id = await identify(report);
  const entry = (backupId) => prepareRecord(
    {workspace:'local', destination:'new', backupId},
    {mutation:crypto.randomUUID(),version:1,revision:2,data:{}},
    raw, 'owner', {rows:[{source:'source',target:1}]}
  );
  const original = await entry(id);
  assert.match(original.backup, /Restore unverified/);
  assert.deepEqual(original.pending, ["Compare imported rows and files", "Verify a separate restore"]);
  await assert.rejects(identify({}), /complete rehearsal/);
  assert.equal(tables.length,40);
  const reordered = {workspace:'local',inventory:Object.fromEntries(Object.entries(report.inventory).reverse())};
  assert.equal(retryRecord([original],await entry(await identify(reordered))),original);
  await assert.rejects(entry(undefined),/original backup/);
  assert.throws(() => retryRecord([{...original,backupId:undefined}],original),/earlier import/);
  for (const name of tables) {
    const changed = structuredClone(report);
    changed.inventory[name].sha256 = 'f'.repeat(64);
    if (name === 'tasks') await assert.rejects(identify(changed),/same 6.4 export/);
    else {
      const next = await entry(await identify(changed));
      assert.throws(() => retryRecord([original],next),/earlier import/);
    }
    delete changed.inventory[name];
    await assert.rejects(identify(changed),/complete rehearsal/);
  }
  await assert.rejects(identify({...report,workspace:'other'}),/same 6.4 export/);
  report.inventory.tasks.rows++;
  await assert.rejects(identify(report),/same 6.4 export/);
  report.inventory.users.sha256='bad';
  await assert.rejects(identify(report),/incomplete/);
});

test('a tasks-only preview cannot import until the matching private backup report is selected', async t => {
  const host = await start();
  t.after(()=>host.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(6000);
  await signup(page,host.url);
  await page.keyboard.press('Alt+p');
  await page.click('.migrate-start');
  await page.setInputFiles('.issue-import [name=file]', {
    name:'tasks.json',mimeType:'application/json',buffer:Buffer.from(raw)
  });
  await page.waitForFunction(()=>document.querySelector('.issue-import textarea').value.length);
  await page.click('#preview-import');
  await page.getByText(/Preview only\. Open Change/).waitFor();
  assert.ok(await page.locator('#apply-import').isHidden());
  await page.click('#sources summary');
  await selectReport(page,raw+' ');
  await page.click('#preview-import');
  await page.getByText(/same 6.4 export/).waitFor();
  assert.ok(await page.locator('#apply-import').isHidden());
  await selectReport(page,raw);
  await page.click('#preview-import');
  await page.waitForSelector('#backup-ready');
  assert.ok(await page.locator('#apply-import').isDisabled());
  await page.check('#backup-ready');
  assert.ok(await page.locator('#apply-import').isEnabled());
  assert.equal(await page.evaluate(()=>db.tasks.length),0);
});

for (const dark of [false, true])
  test("Migration boundaries before and after save " + dark, async (t) => {
    const host = await start();
    t.after(() => host.close());
    const browser = await browserFor(t);
    const page = await browser.newPage({
      colorScheme: dark ? "dark" : "light",
    });
    page.setDefaultTimeout(5000);
    await page.goto(host.url + "/?personal");
    await page.waitForSelector("header");
    await synced(page);
    await page.waitForSelector(dark ? "body.dark" : "body:not(.dark)");
    await page.evaluate(async () => {
      const get = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "operations") {
          IDBObjectStore.prototype.getAll = get;
          throw Error("Full");
        }
        return get.apply(this, args);
      };
      const { openImport } = await import("/import-dialog.js");
      openImport(0, true);
    });
    await page.getByText(/Private migration history is unavailable/).waitFor();
    const file = async (name, text) =>
      page.setInputFiles(".issue-import [name=" + name + "]", {
        name: name + ".json",
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
    await page.evaluate(() => {
      const get = Object.getOwnPropertyDescriptor(Blob.prototype, "size").get;
      Object.defineProperty(File.prototype, "size", {
        get() {
          return this.name.startsWith("big") ? 67108865 : get.call(this);
        },
      });
    });
    const big = (name) =>
      page.setInputFiles(".issue-import [name=" + name + "]", {
        name: "big.json",
        mimeType: "application/json",
        buffer: Buffer.from("[]"),
      });
    await big("file");
    await page.getByText(/Choose tasks.json up to/).waitFor();
    await file("file", raw);
    await page.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length,
    );
    await big("inventory");
    await page.click("#preview-import");
    await page.getByText(/Choose a backup report up to/).waitFor();
    await file("inventory", "{");
    await page.click("#preview-import");
    await page.getByText(/Choose a readable rehearsal/).waitFor();
    await selectReport(page, raw);
    async function preview() {
      if (await page.locator("#preview-import").isHidden())
        await page.click("#sources summary");
      await page.click("#preview-import");
      await page.check("#backup-ready");
    }
    for (const [change, expected] of [
      ["viewer", /Check editing access/],
      ["member", /Preview again/],
      ["ending", /Review the destination/],
    ]) {
      await preview();
      const message = await page.evaluate(async (change) => {
        if (change === "ending") ending = true;
        else db.accounts[me].role = change;
        await document.querySelector("#apply-import").onclick();
        ending = false;
        db.accounts[me].role = "owner";
        return document.querySelector(".issue-import [role=alert]").textContent;
      }, change);
      assert.match(message, expected);
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
    }
    await preview();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "operations") {
          session.revision++;
          IDBObjectStore.prototype.put = put;
        }
        return put.apply(this, args);
      };
    });
    await page.click("#apply-import");
    await page
      .getByText(/Check the migration receipt before continuing/)
      .waitFor();
    assert.ok(await page.locator("#apply-import").isHidden());
    assert.equal(await page.evaluate(() => db.tasks.length), 0);
    await page.reload();
    await page.waitForSelector("header");
    await synced(page);
    await page.keyboard.press("Alt+p");
    await page.click(".migrate-start");
    await selectReport(page, raw);
    await file("file", raw);
    await page.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length,
    );
    await preview();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "operations" && args[0].phase === "committed") {
          session.revision++;
          throw Error("Storage full");
        }
        return put.apply(this, args);
      };
    });
    await page.click("#apply-import");
    await page.getByText(/Saved. Download the report/).waitFor();
    await page
      .locator(".issue-import")
      .getByText("Done", { exact: true })
      .waitFor();
    await page.reload();
    await page.waitForSelector("header");
    await synced(page);
    assert.deepEqual(
      await page.evaluate(async () => {
        const { readRecords } = await import("/migration-receipts.js");
        return [
          db.tasks.length,
          (await readRecords(session.workspace, session.accounts[me].id)).map(
            (r) => r.phase,
          ),
        ];
      }),
      [3, ["unconfirmed"]],
    );
  });

test("partial 6.4 mappings name backup fields without copying private metadata", () => {
  const source = row(7, {
    comments: [{ author: "Sam", timestamp: "2026-12-10", text: "Done", id: "EXCLUDED" }],
    subtasks: [{ title: "Check", completed: true, assignee: "EXCLUDED" }],
    verificationSteps: [{ description: "Verify", checked: false, note: "EXCLUDED" }],
    dependencies: { reason: "EXCLUDED" },
    timeTracking: { totalSeconds: 60, entries: [{ text: "EXCLUDED" }] },
  });
  const plan = planMigration(board, JSON.stringify([source]));
  assert.deepEqual(plan.report[0].backupFields, [
    "subtasks[0].assignee",
    "verificationSteps[0].note",
    "comments[0].id",
    "dependencies.reason",
    "timeTracking.entries",
  ]);
  assert.equal(plan.tasks[0].minutes, 1);
  assert.equal(plan.report[0].sourceSeconds, 60);
  assert.equal(plan.report[0].minutes, 1);
  assert.equal(plan.report[0].discardedSeconds, 0);
  for (const [priority, label] of Object.entries({
    critical: "Urgent", high: "High", medium: "Normal", low: "Low",
  })) {
    const input = { ...row(8, { priority }), priority };
    const mapped = planMigration({ ...board, types: ["Bug"] }, JSON.stringify([input]));
    const [item] = mapped.report;
    assert.equal(item.sourceType, "bug");
    assert.equal(item.type, "Bug");
    assert.equal(item.sourcePriority, priority);
    assert.equal(item.priority, label);
  }
  assert.doesNotMatch(JSON.stringify([plan.report, plan.data]), /EXCLUDED/);
});

function checkConversions(rows) {
  assert.equal(rows.length, 4);
  const { sourceType, type, sourcePriority, priority, sourceSeconds, minutes, discardedSeconds } = rows[0];
  assert.deepEqual(
    [sourceType, type, sourcePriority, priority, sourceSeconds, minutes, discardedSeconds],
    ["bug", "bug", "high", "High", 121, 2, 1],
  );
  assert.equal(rows[1].minutes, 0);
  assert.equal(rows[1].discardedSeconds, 0);
  assert.ok(!("minutes" in rows[3]));
}
