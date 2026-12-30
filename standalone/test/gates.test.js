import { browserFor } from "./browser-fixture.js";
import { checkWriters, reviewDrafts } from "./review-writers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { storage } from "../store.js";
import { reviewEvidence } from "../public/review.js";
import { start, signup, synced, credentials } from "./support.js";
test("Direct writes recheck proof, role and explicit human decision at each required transition", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const { code } = db.admin(db.session(owner.key), "invite", {
    label: "Reviewer",
  });
  const reviewer = await db.auth("join", {
    ...credentials,
    name: "Eli",
    username: "eli",
    code,
  });
  function write(auth, edit) {
    const actor = db.session(auth.key),
      state = db.read(actor);
    const data = { ...state.shared, ...state.prefs };
    edit(data.tasks?.[0], data, actor);
    return db.write(actor, { ...state, name: actor.name, data }, false, false, [
      "Veritas",
    ]);
  }
  const drafts = reviewDrafts();
  const task = {
    id: 1,
    p: 0,
    title: "Review the helper draft",
    s: 0,
    owner: 0,
    reviewer: 1,
    type: 0,
    minutes: 0,
    date: "",
    bin: "",
    checks: [],
    events: [],
    executor: "Veritas",
    output: drafts[0],
  };
  write(owner, (_, data) =>
    Object.assign(data, {
      projects: ["Launch"],
      templates: [],
      tasks: [task],
      types: ["Copy"],
      messages: [],
    }),
  );
  write(owner, (t) => (t.gate = { proof: 1, approval: true }));
  const move = (n) => (t) => (t.s = n);
  for (const n of [1, 2, 3])
    assert.throws(() => write(owner, move(n)), /add a goal/);
  assert.throws(
    () => write(reviewer, (t) => (t.gate.proof = 0)),
    /owner or admin/,
  );
  assert.throws(
    () =>
      write(owner, (t) => {
        delete t.gate;
        t.s = 3;
      }),
    /add a goal/,
  );
  assert.throws(
    () =>
      write(owner, (t) => {
        t.gate.proof = 0;
        t.s = 1;
      }),
    /separately/,
  );
  function add(kind, values, who = owner) {
    const id = crypto.randomUUID();
    write(who, (_, board, actor) =>
      (board.goalEvents ??= []).push({
        id,
        kind,
        actor: actor.id,
        at: Date.now(),
        task: 1,
        ...values,
      }),
    );
    return id;
  }
  // Every forward path, including a jump straight to Done.
  for (const threshold of [0, 1, 2, 3]) {
    write(owner, t => (t.gate.proof = threshold));
    const { shared, accounts } = db.read(db.session(owner.key));
    for (let from = 0; from < 3; from++) {
      for (let to = from + 1; to <= 3; to++) {
        const issue = stageIssue(shared, { ...shared.tasks[0], s: from }, to, accounts);
        if (threshold && to >= threshold) assert.match(issue, /editor must add a goal/);
        else if (to === 3 && from !== 2) assert.match(issue, /explicit decision/);
        else assert.equal(issue, undefined);
      }
    }
  }
  write(owner, t => (t.gate.proof = 1));
  const goal = add("create", { title: "Publish a useful announcement" });
  const check = add("add", { goal, title: "Check offline support", method: "Test" });
  function proof(product, edition = 1, who = owner) {
    return add(
      "record",
      {
        goal,
        check,
        edition,
        revision: 1,
        product,
        note: edition === 1 ? "Mentions offline use" : "Covers offline use and sync",
        outcome: "Passed",
      },
      who,
    );
  }
  proof(1, 1, reviewer);
  db.admin(db.session(owner.key), "role", {
    id: reviewer.actor,
    role: "viewer",
  });
  assert.throws(() => write(owner, move(1)), /passing evidence/);
  proof(1);
  write(owner, move(1));
  assert.throws(() => write(owner, move(2)), /active reviewer/);
  db.admin(db.session(owner.key), "role", {
    id: reviewer.actor,
    role: "reviewer",
  });
  write(owner, (t) => {
    t.versions = [t.output];
    t.output = drafts[1];
  });
  assert.throws(() => write(owner, move(2)), /passing evidence/);
  const stale = db.read(db.session(owner.key));
  for (const threshold of [1, 2, 3]) {
    for (let from = 0; from < 3; from++) {
      for (let to = Math.max(from + 1, threshold); to <= 3; to++) {
        const candidate = { ...stale.shared.tasks[0], s: from, gate: { proof: threshold, approval: true } };
        assert.match(stageIssue(stale.shared, candidate, to, stale.accounts), /active editor must record passing evidence/);
      }
    }
  }
  assert.throws(() => proof(1), /current work product/);
  proof(2);
  write(owner, move(2));
  add("edit", { goal, check, title: "Check offline and sync details", method: "Test" });
  assert.throws(() => write(owner, move(3)), /passing evidence/);
  proof(2, 2);
  assert.throws(
    () =>
      write(owner, (t) => {
        t.events.push([0, "Approved by hook", "now", "activity"]);
        t.decision = "Approved";
        t.s = 3;
      }),
    /explicitly approve/,
  );
  const approve = (t, data, actor) => {
    t.events.push([
      actor.slot,
      "Approved",
      "now",
      "decision",
      reviewEvidence(t), { at: Date.now(), alternatives: "", product: 2, goalCount: data.goalEvents.length },
    ]);
    t.decision = "Approved";
    t.s = 3;
  };
  assert.throws(() => write(owner, approve), /explicitly approve/);
  checkWriters(host, drafts, db, owner, reviewer, () => write(reviewer, approve));
  const finished = db.read(db.session(owner.key)).shared.tasks[0];
  assert.equal(finished.decision, "Approved");
  assert.equal(finished.events.at(-1)[0], 1);
});
for (const phone of [true, false])
  for (const expire of [false, true]) test(
    (expire ? "Review shows active exceptions and keeps notes on expiry on " :
      "Advisory task, rejected completion and evidence retry on ") +
      (phone ? "phone" : "desktop"),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: phone ? 320 : 1440, height: 900 },
        colorScheme: phone ? "dark" : "light",
      });
      page.setDefaultTimeout(4500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      if (phone) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      const press = async (sel) => {
        await page.locator(sel).first().press("Enter");
        await synced(page);
      };
      const act = (key) => press('[data-a^="' + key + '"]:visible');
      const submit = () => press(":is(.screen,.task-editor) .primary");
      const fill = (key, text) => page.fill(":is(.screen,.task-editor) [name=" + key + "]", text);
      for (const title of ["Simple task", "Check the release notes"]) {
        await page.evaluate(() => action("new"));
        await fill("title", title);
        await submit();
        if (title === "Simple task") {
          await act("complete");
          assert.equal(await page.evaluate(() => task().s), 3);
        }
      }
      await act("taskSections");
      await act("section:Goals");
      await act("goal:create");
      await fill("title", "Publish the release notes");
      await submit();
      await act("goal:add");
      await fill("title", "Confirm the fixes are listed");
      await submit();
      await act("goal:rules");
      await page.selectOption("[name=proof]", "3");
      await submit();
      await act("section:Plan");
      await act("complete");
      assert.equal(await page.evaluate(() => task().s), 0);
      assert.match(await page.innerText("#toast"), /work product/);
      await act("output");
      await fill("text", "Fixed sign-up errors.");
      await submit();
      await act("complete");
      assert.equal(await page.evaluate(() => task().s), 0);
      await page.locator(".task-goals").evaluate((el) => el.scrollIntoView());
      assert.match(
        await page.locator(".task-goals").innerText(),
        /passing evidence/,
      );
      if (process.env.GATE_DIR) {
        await mkdir(process.env.GATE_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.GATE_DIR, phone ? "phone.png" : "desktop.png"),
        });
      }
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: {
                type: "tag",
                values: [
                  "wcag2a",
                  "wcag2aa",
                  "wcag21a",
                  "wcag21aa",
                  "wcag22aa",
                ],
              },
            })
          ).violations.map((v) => v.id),
        ),
        [],
      );
      await act("taskSections");
      await act("section:Goals");
      await act("goal:allow");
      await submit();
      await act("goal:waive");
      await fill("note", "Printed copy verified by the organizer.");
      await page.selectOption("[name=hours]", "4");
      await submit();
      await act("section:Results");
      const exception = page.locator(".verification");
      const exceptionText = await exception.innerText();
      assert.match(exceptionText, /Exception until.*Printed copy/);
      assert.doesNotMatch(exceptionText, /Missing result/);
      if (expire) {
        await act("taskSections");
        await act("section:Plan");
        await act("review");
        await act("approve");
        const summary = page.locator("[data-review-checks]");
        const text = await summary.innerText();
        assert.match(text, /Confirm the fixes are listed/);
        assert.match(text, /Exception until/);
        assert.match(text, /Printed copy verified by the organizer/);
        assert.match(text, /Work may advance without this result. Approval rules still apply/);
        await fill("text", "I checked the release notes.");
        const before = await page.evaluate(() => Date.now());
        await page.clock.setFixedTime(new Date(before + 5 * 3600000));
        await submit();
        assert.match(await page.innerText("[data-review-error]"), /passing evidence/);
        assert.equal(await summary.isVisible(), false);
        assert.equal(await page.locator("[data-review-error]:focus").count(), 1);
        assert.equal(await page.inputValue(".screen [name=text]"), "I checked the release notes.");
        assert.equal(await page.evaluate(() => task().s), 2);
        assert.ok(!(await page.evaluate(() => task().decision)));
        return;
      }
      if (process.env.EXCEPTION_DIR) {
        await mkdir(process.env.EXCEPTION_DIR, { recursive: true });
        await exception.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(process.env.EXCEPTION_DIR, phone ? "320.png" : "1440.png"),
        });
      }
      await act("taskSections");
      await act("section:Goals");
      await act("goal:revoke");
      await submit();
      await act("section:Plan");
      await act("complete");
      assert.equal(await page.evaluate(() => task().s), 0);
      await act("goal:record");
      await page.selectOption("[name=outcome]", "Passed");
      await fill("note", "Checked against the change list.");
      await submit();
      await act("complete");
      await page.reload();
      await page.waitForSelector("header");
      assert.equal(
        await page.evaluate(() => db.tasks.find((t) => t.id === 2).s),
        3,
      );
    },
  );

import {
  checkScope,
  permissionFor,
  proofIssue,
  stageIssue,
} from "../public/gates.js";
import { projectGoals } from "../public/goals.js";

test("Exceptions require an owner opt-in, current authority, one grant and a matching revision", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const db = storage(host.dir);
  t.after(() => db.close());
  const owner = await db.auth("setup", credentials);
  const { code } = db.admin(db.session(owner.key), "invite", {
    label: "Operator",
  });
  const member = await db.auth("join", {
    ...credentials,
    username: "operator",
    name: "Operator",
    code,
  });
  function write(who, edit) {
    const u = db.session(who.key),
      state = db.read(u),
      data = { ...state.shared, ...state.prefs };
    edit(data, u);
    return db.write(u, { ...state, name: u.name, data });
  }
  const read = () => db.read(db.session(owner.key));
  const role = (role) =>
    db.admin(db.session(owner.key), "role", { id: member.actor, role });
  write(owner, (data) =>
    Object.assign(data, {
      tasks: [
        {
          id: 1,
          p: 0,
          title: "Schedule",
          s: 0,
          owner: 0,
          reviewer: 1,
          type: 0,
          minutes: 0,
          date: "",
          bin: "",
          checks: [],
          events: [],
          output: "Friday",
        },
      ],
      projects: ["Launch"],
      types: ["Copy"],
      templates: [],
      messages: [],
    }),
  );
  write(owner, (data) => (data.tasks[0].gate = { proof: 1, approval: true }));
  const add = (who, kind, props) => {
    const id = crypto.randomUUID();
    write(who, (data, u) =>
      (data.goalEvents ??= []).push({
        id,
        kind,
        actor: u.id,
        at: Date.now(),
        task: 1,
        ...props,
      }),
    );
    return id;
  };
  const goal = add(owner, "create", { title: "Announce event" });
  const check = add(owner, "add", {
    goal,
    title: "Check date",
    method: "Human review",
  });
  // A choice in History records intent. It grants no permission, even
  // when the owner describes the decision as an exception.
  const prior = read().shared;
  write(owner, (data, u) => {
    data.workNotes = [{
      id: crypto.randomUUID(), task: 1, actor: u.id, kind: "decision",
      edition: 1, previous: null, at: Date.now(),
      body: "Accept the paper confirmation for this date only.",
      alternatives: "Wait for email", evidence: "Signed schedule",
      tradeoff: "Manual check", reconsider: "The date changes",
    }];
  });
  const logged = read();
  assert.deepEqual(logged.shared, { ...prior, workNotes: logged.shared.workNotes });
  assert.equal(logged.shared.workNotes.length, 1);
  assert.match(proofIssue(logged.shared, logged.shared.tasks[0], logged.accounts), /passing evidence/);
  const scope = checkScope(read().shared.tasks[0]);
  const allow = { goal, check, scope, product: 1, revision: 1, edition: 1 };
  const request = {
    goal,
    check,
    permission: crypto.randomUUID(),
    expires: Date.now() + 3600000,
    note: "Confirmed on paper",
    role: "owner",
  };
  assert.throws(() => add(owner, "waive", request));
  assert.throws(() => add(member, "allow", allow), /owner/);
  role("admin");
  assert.throws(() => add(member, "allow", allow), /owner/);
  const permission = add(owner, "allow", allow);
  const grant = { ...request, permission, role: "admin" };
  for (const invalid of [
    { note: " " },
    { role: "owner" },
    { expires: Date.now() - 1 },
    { expires: Date.now() + 90000000 },
  ])
    assert.throws(() => add(member, "waive", { ...grant, ...invalid }));
  add(member, "waive", grant);
  assert.throws(() => add(member, "waive", grant));
  const { shared: board, accounts } = read(),
    task = board.tasks[0];
  assert.equal(proofIssue(board, task, accounts), undefined);
  assert.match(stageIssue(board, task, 3, accounts), /explicit decision/);
  const g = projectGoals(board.goalEvents).get(goal);
  assert.equal(permissionFor({ ...task, id: 2 }, g, g.checks.get(check), accounts), undefined);
  assert.equal(permissionFor(task, g, { ...g.checks.get(check), id: crypto.randomUUID() }, accounts), undefined);
  assert.deepEqual(task.gate, prior.tasks[0].gate);
  assert.equal(
    permissionFor(task, g, g.checks.get(check), accounts, grant.expires),
    undefined,
  );
  for (const changes of [
    { title: "Changed" },
    { output: "Monday" },
    { owner: 1 },
    { reviewer: -1 },
  ])
    assert.match(
      proofIssue(board, { ...task, ...changes }, accounts),
      /passing evidence/,
    );
  assert.throws(() => write(owner, data => (data.tasks[0].s = 3)), /explicit decision/);
  assert.throws(() => write(member, data => {
    data.tasks[0].gate.approval = false;
    data.tasks[0].s = 3;
  }), /separately/);
  for (const child of [false, true]) {
    assert.throws(() => write(owner, data => {
      const current = data.tasks[0];
      const other = { ...current, id: 2, title: "Required signoff" };
      delete other.gate;
      if (child) other.parent = current.id;
      else current.links = [{ v: 1, kind: "dependsOn", target: other.id }];
      data.tasks.push(other);
      current.s = child ? 3 : 1;
    }), child ? /subtasks first/ : /VK-2 first/);
  }
  assert.deepEqual(read().shared, board);
  role("member");
  assert.throws(
    () => write(owner, (data) => (data.tasks[0].s = 1)),
    /passing evidence/,
  );
  assert.equal(read().shared.goalEvents.at(-1).kind, "revoke");
  role("admin");
  assert.throws(
    () => write(owner, (data) => (data.tasks[0].s = 1)),
    /passing evidence/,
  );
  assert.throws(() => add(member, "waive", grant));
  const fresh = add(owner, "allow", allow);
  add(owner, "waive", { ...request, permission: fresh });
  write(owner, (data) => (data.tasks[0].s = 1));
  add(owner, "edit", {
    goal,
    check,
    title: "Confirm the room",
    method: "Test",
  });
  assert.throws(
    () => write(owner, (data) => (data.tasks[0].s = 2)),
    /passing evidence/,
  );
  for (const [i, method] of ["Test", "Artifact", "Other"].entries()) {
    if (i) add(owner, "edit", { goal, check, title: "Confirm the room", method });
    assert.throws(() => add(owner, "allow", { ...allow, edition: 2 + i }), /Invalid goal history/);
    assert.throws(() => write(owner, data => (data.tasks[0].s = 2)), /passing evidence/);
  }
  assert.equal(
    read().shared.goalEvents.filter((x) => x.kind === "waive").length,
    2,
  );
});

test("two sessions retain a decision note through exception expiry and a new proof", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const { client } = await import("./round-client.js");
  const owner = client(host);
  await owner("setup", credentials);
  const { code } = await owner("invite", { label: "Reviewer" });
  await client(host)("join", { ...credentials, code, username: "eli", name: "Eli" });
  const change = async (apply) => {
    const state = await owner("state");
    const data = { ...state.prefs, ...state.shared };
    apply(data, state.accounts[0].id);
    await owner("save", { ...state, data, name: credentials.name });
  };
  await change(data => Object.assign(data, {
    projects: ["Launch"], types: ["Release"], messages: [], templates: [],
    tasks: [{ id: 1, p: 0, title: "Check the checkout fix", output: "Retry creates one order",
      owner: 0, reviewer: 1, type: 0, s: 0, minutes: 0, bin: "", date: "", checks: [], events: [] }],
  }));
  await change(data => data.tasks[0].s = 2);
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(host.url);
  await page.fill("[name=username]", "eli");
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  const open = async (op) => {
    await page.evaluate(op => {openTask(1); action(op)}, op);
    await page.waitForSelector(".screen [name=text]");
  };
  const submit = async () => {
    await page.locator(".screen .primary").first().press("Enter");
    await synced(page);
  };
  await open("revise");
  await page.fill(".screen [name=text]", "Show the retry test.");
  await submit();
  const state = () => owner("state").then(x => x.shared);
  assert.equal((await state()).tasks[0].decision, "Changes requested");
  await change(data => data.tasks[0].gate = { proof: 3, approval: true });
  const event = async (kind, fields) => {
    const id = crypto.randomUUID();
    await change((data, actor) => (data.goalEvents ??= []).push({
      id, actor, kind, at: Date.now(), task: 1, ...fields,
    }));
    return id;
  };
  const goal = await event("create", { title: "Verify checkout" });
  const check = await event("add", {goal, title:"Verify a single order", method:"Human review"});
  const scope = checkScope((await state()).tasks[0]);
  const proof = {goal, check, product:1, revision:1, edition:1};
  const permission = await event("allow", {...proof, scope});
  await change(data => { data.tasks[0].s = 2; delete data.tasks[0].decision; });
  const expires = Date.now() + 4000;
  await event("waive", {goal, check, permission, expires, note:"Manual verification pending", role:"owner"});
  await page.reload();
  await page.waitForSelector("header");
  await open("approve");
  assert.match(await page.innerText("[data-review-checks]"), /Manual verification pending/);
  const note = "One order after a second click.";
  await page.fill(".screen [name=text]", note);
  await new Promise(resolve => setTimeout(resolve, Math.max(0, expires - Date.now() + 5)));
  await submit();
  assert.match(await page.innerText("[data-review-error]"), /passing evidence/);
  assert.equal(await page.inputValue(".screen [name=text]"), note);
  assert.equal((await state()).tasks[0].s, 2);
  await event("record",{...proof, note:"Retried and counted one saved order", outcome:"Passed"});
  await page.reload();
  await page.waitForSelector("header");
  await page.waitForSelector(".screen [name=text]");
  assert.equal(await page.inputValue(".screen [name=text]"), note);
  await submit();
  const final = (await state()).tasks[0];
  assert.equal(final.s, 3);
  assert.deepEqual(final.events.filter(e=>e[3]==="decision").map(e=>e[1]),
    ["Changes requested · Show the retry test.","Approved · "+note]);
  await page.goto(host.url + "/task/1?tab=results");
  const decisions = page.locator("vk-decisions");
  await decisions.waitFor();
  await decisions.locator('[data-outcome="approved"]').getByText(note, {exact:false}).first().waitFor();
  await decisions.locator('[data-outcome="returned"]').getByText('Show the retry test.', {exact:false}).first().waitFor();
  t.diagnostic(JSON.stringify({browser:page.context().browser().version(), source:process.env.VERITAS_TEST_REVISION || 'local workspace'}));
});

test("Software proof applies to direct completion and delivery even without a project gate", async () => {
  const { gateError, proofIssue, softwareEvidence } = await import("../public/gates.js");
  const task = { id: 1, s: 1, p: 0, procedure: { starterId: "pilot-software" } };
  const board = t => ({ projects: ["Launch"], tasks: [t] });
  const check = output => {
    const done = { ...task, s: 3, output };
    const error = gateError(board(task), board(done), [], { id: "owner", role: "owner" });
    assert.equal(error, proofIssue(board(done), done, []));
    return error;
  };
  assert.match(check("Recording attached"), /build ID/);
  assert.match(check("Build ID · git-18\nActual assertions ·  "), /actual assertions/);
  assert.match(check("Build ID · \nActual assertions · Draft recovered"), /build ID/);
  assert.equal(check("Build ID · git-18\nActual assertions · Draft recovered"), undefined);
  assert.equal(softwareEvidence({...task, procedure: {starterId:"pilot-service"}}), undefined);
});
