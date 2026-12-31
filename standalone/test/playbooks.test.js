import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { start, signup, synced, credentials } from "./support.js";

for (const personal of [false, true])
  test(
    "Draft, publish, retire and restore " +
      (personal ? "personal" : "shared") +
      " playbooks",
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        colorScheme: personal ? "dark" : "light",
        viewport: { width: personal ? 390 : 1440, height: 880 },
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      const click = async (action) => {
        await page
          .locator('[data-a="' + action + '"]:visible')
          .first()
          .click();
        await synced(page);
      };
      const open = async () => {
        await page.reload();
        await page.waitForSelector("header");
        if (personal) await click("menu");
        await click("go:library");
        await click("tab:1");
      };
      const fill = (name, value) =>
        page.fill(".screen [name=" + name + "]:visible", value);
      const submit = async (draft = false) => {
        await page.click(
          draft ? ".screen [value=draft]" : ".screen button.primary",
        );
        await synced(page);
      };
      const capture = async (name) => {
        if (!process.env.PLAYBOOK_DIR) return;
        await mkdir(process.env.PLAYBOOK_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.PLAYBOOK_DIR +
            "/" +
            name +
            (personal ? "-phone" : "-desktop") +
            ".png",
          fullPage: true,
        });
      };
      await open();
      await click("newSop");
      await page.keyboard.press("Escape");
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.a),
        "newSop",
      );
      await click("newSop");
      await click("sop");
      assert.equal(
        await page.evaluate(() => document.activeElement.name),
        "title",
      );
      const review = async () => {
        await page
          .getByRole("button", { name: "Save SOP", exact: true })
          .press("Enter");
        await page.locator("dialog.sop-save[open]").waitFor();
      };
      const decide = async (value) => {
        await page.click('dialog.sop-save [value="' + value + '"]');
        await synced(page);
      };
      await page.selectOption(".screen [name=format]", "agent");
      await fill("title", "Prepare event");
      await fill("text", "Confirm the venue");
      await review();
      await fill("proof", "Attach the receipt");
      await page.keyboard.press("Escape");
      assert.equal(
        await page.evaluate(() => db.procedureDrafts?.length ?? 0),
        0,
      );
      await page.selectOption(".screen [name=format]", "business");
      await review();
      assert.equal(
        await page.inputValue(".screen [name=proof]:visible"),
        "Attach the receipt",
      );
      await fill("proof", "");
      await decide("draft");
      await open();
      assert.equal(await page.locator('[data-a="startSop:3"]').count(), 0);
      await click("resumeSop:0");
      assert.equal(
        await page.inputValue(".screen [name=title]"),
        "Prepare event",
      );
      const details = page.getByRole("button", { name: "Review details" });
      assert.equal(await details.getAttribute("aria-expanded"), "false");
      await details.press("Enter");
      await page.selectOption(".screen [name=assignee]:visible", "0");
      const controls = {
        scope: "Launch venues only",
        approver: "Operations lead",
        escalation: "Stop and call the venue manager if the date changes.",
        exceptions: "Hold the booking if the deposit is missing.",
        trigger: "Venue selected",
      };
      for (const [key, value] of Object.entries(controls)) await fill(key, value);
      await fill("proof", "Receipt from venue");
      await details.press("Space");
      assert.equal(
        await page.locator(".sop-review").first().isVisible(),
        false,
      );
      await fill("roles", "Coordinator confirms");
      await fill("reviewDate", "2027-07-01");
      await fill("change", "Initial event checklist");
      await submit();
      await open();
      assert.equal(await page.locator('[data-a="resumeSop:0"]').count(), 0);
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await click("startSop:3");
      await submit();
      await page.waitForSelector("article h1");
      await click("section:Workflow");
      const controlsPanel = page.locator(".workflow details");
      assert.equal(await controlsPanel.evaluate(el => el.open), false);
      await controlsPanel.locator("summary").press("Enter");
      await click("reopen");
      await page.locator(".workflow").getByText("Running", { exact: true }).waitFor();
      const active = await page.evaluate(() => task());
      await open();
      await click("sop:3");
      await review();
      assert.equal(
        await page.inputValue(".screen [name=proof]"),
        "Receipt from venue",
      );
      await capture("review");
      await page.getByRole("button", { name: "Back to editing" }).click();
      await fill("text", "This draft will become stale");
      await review();
      await decide("draft");
      await click("sop:3");
      await fill("text", "Confirm the stage");
      await fill("change", "Change meeting place");
      await review();
      await decide("publish");
      await click("resumeSop:0");
      await submit();
      assert.match(await page.innerText("#toast"), /changed/);
      await click("close");
      await click("readSop:3");
      await capture("history");
      await click("revision:3:0");
      await page.getByText("Compare with version 2").press("Enter");
      const changes = page.locator(".screen details[open]");
      assert.match(await changes.innerText(), /Confirm the venue[\s\S]*Confirm the stage/);
      assert.doesNotMatch(await changes.innerText(), /Receipt from venue/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const priorDownload = page.waitForEvent("download");
      await click("exportSop:3:0");
      const prior = JSON.parse(await readFile(await (await priorDownload).path(), "utf8")).procedure;
      assert.equal(prior.version, 1);
      assert.equal(prior.history, undefined);
      await page.locator('[data-a="cloneSop:3:0"]').press("Enter");
      assert.equal(await page.inputValue(".screen [name=assignee]:visible"), "-1");
      assert.equal(await page.inputValue(".screen [name=text]:visible"), prior.steps.join("\n"));
      assert.equal(await page.inputValue(".screen [name=title]:visible"), "Copy of " + prior.name);
      assert.equal(await page.evaluate(() => db.sops.length), 4);
      await open();
      await click("readSop:3");
      await click("revision:3:0");
      await click("restoreSop:3:0");
      await open();
      assert.equal(await page.evaluate(()=>db.sops[3].version),2);
      await click("resumeSop:1");
      await fill("change", "Restore original venue confirmation");
      await submit();
      await click("readSop:3");
      await click("sopActions:3");
      await click("retireSop:3");
      await submit();
      await open();
      assert.equal(await page.locator('[data-a="startSop:3"]').count(), 0);
      await click("readSop:3");
      await click("sopActions:3");
      await click("retireSop:3");
      await submit();
      await open();
      const state = await page.evaluate(() => ({
        snapshot: db.tasks[0].procedure,
        sop: db.sops[3],
        author: db.accounts[me].id,
      }));
      assert.equal(state.snapshot.version, 1);
      const [first, second, rollback] = state.sop.history;
      for (const revision of [first, second, rollback, state.sop]) {
        assert.equal(revision.author, state.author);
        assert.equal(revision.owner, 0);
        for (const [key, value] of Object.entries(controls))
          assert.equal(revision[key], value, key);
      }
      assert.equal(first.change, "Initial event checklist");
      assert.equal(second.change, "Change meeting place");
      assert.equal(rollback.change, "Restore original venue confirmation");
      assert.deepEqual(rollback.steps, first.steps);
      assert.deepEqual(state.snapshot.steps, first.steps);
      assert.equal(state.snapshot.owner, 0);
      for (const [key, value] of Object.entries(controls))
        assert.equal(state.snapshot[key], value, key);
      assert.equal(state.snapshot.proof, "Receipt from venue");
      assert.equal(state.sop.version, 5);
      assert.equal(state.sop.author, state.author);
      assert.equal(state.sop.retired, false);
      assert.deepEqual(
        state.sop.history.map((s) => s.version),
        [1, 2, 3, 4],
      );
      assert.deepEqual(state.sop.steps, ["Confirm the venue"]);
      assert.deepEqual(state.sop.history[1].steps, ["Confirm the stage"]);
      assert.equal(state.sop.trigger, "Venue selected");
      assert.equal(state.sop.reviewDate, "2027-07-01");
      assert.equal(state.sop.roles, "Coordinator confirms");
      const rejected = await page.evaluate(async () => {
        const save = async (edit) => {
          const data = structuredClone(db);
          edit(data);
          try {
            await api("save", {
              name: db.people[me],
              data,
              version: session.version,
              revision: session.revision,
            });
            return false;
          } catch {
            return true;
          }
        };
        return [
          await save((d) => (d.sops[3].history[0].name = "Changed")),
          await save((d) => (d.sops[3].steps = ["Edited in place"])),
          await save((d) => (d.tasks[0].procedure.steps = [])),
          await save((d) => d.sops.pop()),
        ];
      });
      assert.deepEqual(rejected, [true, true, true, true]);
      await click("readSop:2");
      const menu = page.getByRole("button", { name: "SOP actions" });
      await menu.press("Enter");
      await page.keyboard.press("Escape");
      assert.ok(await menu.evaluate((el) => document.activeElement === el));
      await menu.press("Enter");
      const download = page.waitForEvent("download");
      await click("exportSop:2");
      const file = JSON.parse(
        await readFile(await (await download).path(), "utf8"),
      );
      assert.equal(file.format, "veritas-playbook");
      file.procedure.allowed.push({
        name: "Remote publisher",
        usage: "Unavailable",
      });
      await click("close");
      await click("newSop");
      await click("catalog");
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Import SOP" }).press("Enter");
      await (
        await chooser
      ).setFiles({
        name: "procedure.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(file)),
      });
      await page.waitForSelector(".screen [role=alert]");
      assert.match(
        await page.innerText(".screen [role=alert]"),
        /Remote publisher/,
      );
      assert.equal(await page.inputValue(".screen [name=assignee]"), "-1");
      const local = page.locator('.screen fieldset:not([disabled]) [name=tools]');
      assert.equal(await local.evaluateAll(nodes => nodes.some(n => n.checked)), false);
      await local.nth(0).check();
      const consent = page.getByLabel("Allow these actions in this edition");
      await consent.check();
      await local.nth(1).check();
      assert.equal(await consent.isChecked(), false);
      await submit();
      assert.equal(await page.evaluate(() => procedures().length), 4);
      assert.ok(await consent.evaluate(el => el === document.activeElement));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await consent.press("Space");
      await submit();
      await open();
      assert.deepEqual(
        await page.evaluate(() => [
          db.tasks.length,
          db.sops[4].tools,
          db.sops[4].version,
        ]),
        [1, [0, 1], 1],
      );
      const saved = await page.evaluate(() => db.sops[4]);
      assert.match(saved.limits, /Unavailable actions omitted · Remote publisher/);
      assert.deepEqual(saved.steps, file.procedure.steps);
      assert.deepEqual(saved.missingActions, ["Remote publisher"]);
      await click("startSop:4");
      assert.equal(await page.locator('form[data-form^="create:"]').count(), 0);
      await click("sop:4");
      assert.equal(await consent.count(), 0);
      await page.check(".screen [name=resolvedActions]");
      await fill("change", "Use local actions only");
      await review();
      await decide("publish");
      await open();
      assert.equal(await page.evaluate(() => procedureProblem(db.sops[4],db.actions)), undefined);
      assert.equal(await page.evaluate(() => db.tasks.length), 1);
      await page.evaluate(() => openTask(db.tasks[0].id));
      await click("section:Workflow");
      assert.deepEqual(await page.evaluate(() => task()), active);
      assert.equal(await controlsPanel.evaluate(el => el.open), false);
      const workflowText = await page.innerText(".workflow");
      assert.match(workflowText, /Prepare event · v1/);
      assert.match(workflowText, /Confirm the venue/);
      assert.doesNotMatch(workflowText, /Confirm the stage/);
      await page.locator(".workflow").getByText("Running", { exact: true }).waitFor();
      await open();
      await click("startSop:3");
      await submit();
      await page.waitForSelector("article h1");
      const [a,b]=await page.evaluate(()=>db.tasks.map(t=>String(t.id)));
      for(const publish of [false,true]){
        await open();
        await click("readSop:3");
        await click("sopActions:3");
        await click("suggestSop:3");
        const pick=(name,id)=>page.selectOption(".screen [name="+name+"]",id);
        await pick("first",a);
        await pick("second",a);
        await fill("text","Verify the venue address");
        await fill("scope","Booked events");
        await fill("exceptions","Skip online meetings");
        await submit();
        assert.match(await page.innerText("#toast"),/two different tasks/);
        await pick("second",b);
        await submit();
        await page.getByRole("button", { name: "Reject suggestion", exact: true }).waitFor();
        assert.equal(await page.evaluate(()=>db.sops[3].version),5);
        if(!publish){
          await click("discardCorrection:1");
          assert.equal(await page.evaluate(()=>db.procedureDrafts.length),1);
          continue;
        }
        await click("resumeSop:1");
        await page.getByText("Compare with version 5").press("Enter");
        assert.match(await page.innerText(".screen details"),/Confirm the venue/);
        await submit();
        await open();
        const result=await page.evaluate(()=>({s:db.sops[3],snapshots:db.tasks.map(t=>t.procedure.version)}));
        assert.deepEqual(result.snapshots,[5,1]);
        assert.equal(result.s.version,6);
        assert.deepEqual(result.s.steps,["Verify the venue address"]);
        assert.equal(result.s.change,"Correction from VK-"+a+" and VK-"+b);
        assert.equal(result.s.exceptions,"Skip online meetings");
      }
    },
  );

import { storage } from "../store.js";

test("Drafts are private and concurrent publishers must reload", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const user = (account) => db.session(account.key);
  const { code } = db.admin(user(owner), "invite", { label: "Writer" });
  const writer = await db.auth("join", {
    ...credentials,
    username: "writer",
    code,
  });
  const read = (account) => db.read(user(account));
  const save = (account, state, fields) =>
    db.write(user(account), {
      ...state,
      name: credentials.name,
      data: { ...state.prefs, ...state.shared, ...fields },
    });
  const initial = { name: "One", steps: ["First"] };
  save(owner, read(owner), {
    projects: ["One"],
    types: ["Work"],
    messages: [],
    templates: [],
    tasks: [],
    sops: [initial],
    procedureDrafts: [{ name: "Private", steps: ["Secret"] }],
  });
  const stale = read(writer);
  assert.equal(read(owner).prefs.procedureDrafts[0].name, "Private");
  assert.doesNotMatch(JSON.stringify(stale), /Secret/);
  const publish = (author) => ({
    sops: [
      {
        ...initial,
        steps: ["Next"],
        history: [initial],
        version: 2,
        author,
        change: "Replace first step",
      },
    ],
  });
  assert.throws(
    () => save(writer, stale, publish(user(owner).id)),
    /publisher/,
  );
  save(owner, read(owner), publish(user(owner).id));
  assert.throws(
    () => save(writer, stale, publish(user(writer).id)),
    (e) => e.status === 409,
  );
  assert.equal(read(writer).shared.sops[0].author, user(owner).id);
});

test("Initial publication can only reference the original starter history", async () => {
  const { playbookError, starterProcedures } =
    await import("../public/playbooks.js");
  const old = { tasks: [] };
  const initial = starterProcedures()[0];
  const edition = {
    ...initial,
    version: 2,
    history: [initial],
    author: "owner",
    change: "Update schedule",
  };
  const board = { tasks: [], sops: [edition] };
  assert.ok(!playbookError(old, board, "owner", 0));
  initial.name = "Changed earlier title";
  assert.match(playbookError(old, board, "owner", 0), /earlier versions/);
});
