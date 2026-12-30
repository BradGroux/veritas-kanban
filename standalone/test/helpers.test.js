import { browserFor } from "./browser-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir } from "node:fs/promises";
import { assignmentError, helperChoices } from "../public/assignments.js";
import { start, signup, synced } from "./support.js";

const accounts = ["owner", "member", "viewer", "removed", "reviewer"].map(
  (role, i) => ({ id: "a" + i, name: "Person " + i, role }),
);
const task = {
  id: 1,
  p: 0,
  owner: -1,
  reviewer: -1,
  s: 0,
  type: 0,
  events: [],
};
const profile = { key: "a1", project: 0, types: [0], maxOpen: 1 };
const fresh = () => ({
  tasks: [task],
  projects: ["One", "Two"],
  types: ["Design", "Research"],
});
test("Match only independently approved work in this project and type", () => {
  const board = fresh();
  const candidate = () =>
    helperChoices(board, task, accounts).find((x) => x.slot === 1);
  assert.equal(candidate().matched, false);
  const proof = { owner: 1, type: 0, project: 0 };
  const work = {
    ...task,
    id: 2,
    s: 3,
    owner: 1,
    decision: "Approved",
    events: [[0, "Approved", "today", "decision", proof]],
  };
  board.tasks.push(work);
  assert.equal(candidate().approved, 1);
  assert.equal(candidate().matched, true);
  for (const update of [{ type: 1 }, { project: 1 }, { owner: 0 }]) {
    work.events[0][4] = { ...proof, ...update };
    assert.equal(candidate().matched, false);
  }
  work.events[0][4] = proof;
  work.events[0][0] = 1;
  assert.equal(candidate().matched, false);
  board.helperProfiles = [profile];
  assert.ok(candidate().declared);
  assert.ok(candidate().matched);
  assert.equal(
    helperChoices(board, { ...task, reviewer: 1 }, accounts).some(
      (c) => c.matched,
    ),
    false,
  );
  work.s = 1;
  assert.equal(candidate().matched, false);
  work.p = 1;
  assert.equal(candidate().matched, true);
  assert.equal(candidate().total, 1);
  assert.equal(candidate().load, 0);
  assert.deepEqual(
    helperChoices(board, task, accounts).map((x) => x.slot),
    [1, 0],
  );
});

test("Saved configuration does not grant routing, budget or assignment rights", () => {
  const board = fresh(),
    agent = { ...profile, key: "Veritas" };
  board.helperProfiles = [agent];
  // Legacy configurationOnly set at 8e13ede3, shared/src/types/config.types.ts.
  const configOnly = [
    "amp", "gemini", "codex-cloud", "ollama-local", "ollama-cloud", "lm-studio-local",
  ];
  const routes = ["Veritas", ...configOnly];
  const choose = (queue = {}, engines = routes) =>
    helperChoices(board, task, accounts, engines, queue).filter((c) => c.agent);
  assert.deepEqual(
    choose().map((x) => x.key),
    ["Veritas"],
  );
  assert.ok(choose()[0].matched);
  assert.ok(!choose({}, [])[0].matched);
  const assign = (queue = {}, executor = "Veritas") =>
    assignmentError(
      board,
      { ...board, tasks: [{ ...task, executor }] },
      accounts,
      routes,
      accounts[0],
      queue,
    );
  assert.equal(assign(), undefined);
  for (const name of configOnly)
    assert.match(assign({}, name), /available task agent/);
  for (const q of [
    { full: true },
    { busy: ["Veritas"] },
    { unverified: true },
  ]) {
    assert.ok(!choose(q)[0].matched);
    assert.match(assign(q), /available task agent/);
  }
  for (const key of ["suspended", "budgetHold"]) {
    agent[key] = true;
    assert.ok(!choose()[0].matched);
    assert.match(assign(), /available task agent/);
    agent[key] = false;
  }
  assert.match(
    assignmentError(fresh(), board, accounts, routes, accounts[1]),
    /owner or admin/,
  );
  assert.match(
    assignmentError(fresh(), board, accounts, routes, { role: "admin" }),
    /Only the owner/,
  );
  assert.equal(
    assignmentError(
      fresh(),
      { ...board, tasks: [{ ...task, owner: 1 }] },
      accounts,
      routes,
      accounts[0],
    ),
    undefined,
  );
});

for (const personal of [true, false])
  test(
    "Choose a helper without dispatch on " +
      (personal ? "a personal board" : "the host"),
    async (t) => {
      const server = await start(
        personal ? {} : {
          VERITAS_MODEL_URL: "http://127.0.0.1:1",
          VERITAS_HARNESS_URL: "http://127.0.0.1:1/v1/chat/completions",
        },
      );
      t.after(() => server.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1440, height: 910 },
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (/\/api\/agent(\/launch)?$/.test(r.url())) errors.push(r.url());
      });
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(server.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Review release notes");
      await page.selectOption("[name=assignee]", "-1");
      await page.click(".screen button.primary");
      await synced(page);
      const picker = page.locator("vk-helpers");
      const open = async () => {
        await page.locator('[data-a="taskSections"]').press("Enter");
        await page.locator('[data-a="section:Run"]').press("Enter");
        if (!personal) {
          for (const key of ["My harness", "Veritas"]) {
            await picker.locator("select").selectOption(key);
            await picker.getByText("Set task agent", { exact: true }).waitFor();
            const summary = await picker.locator("[data-summary]").innerText();
            assert.match(summary, /Text replies only/);
            assert.match(summary, /board context and recent messages/);
            assert.match(summary, /no tools/);
            assert.match(summary, /Provider connectivity untested/);
            assert.match(summary, /No independently approved/);
          }
          await picker.getByText("Set task agent", { exact: true }).waitFor();
        }
      };
      await open();
      assert.match(await picker.innerText(), /No recorded match/);
      const edit = async () => picker.locator("[data-summary] summary").press("Enter");
      const save = async () => {
        await picker
          .getByRole("button", { name: "Save profile" })
          .press("Enter");
        await synced(page);
      };
      await edit();
      await picker.locator('[name="types"]').first().press("Space");
      await picker.locator('[name="limits"]').fill("Use public drafts only.");
      await picker.locator('[name="maxOpen"]').fill("3");
      await save();
      await picker.getByText("Suggested", { exact: true }).waitFor();
      const detail = await picker.locator("[data-summary]").innerText();
      assert.match(detail, /is a declared skill/);
      assert.match(detail, /Use public drafts only/);
      assert.match(detail, /of 3 in this project/);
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
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      if (process.env.HELPER_DIR) {
        await mkdir(process.env.HELPER_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.HELPER_DIR +
            "/" +
            (personal ? "phone" : "desktop") +
            ".png",
          fullPage: true,
        });
      }
      await edit();
      await picker.locator("[name=suspended]").press("Space");
      await save();
      await picker.getByText(/Suspended in this project/).waitFor();
      assert.equal(await picker.locator("[data-assign]").count(), 0);
      if (personal) {
        // The only human on a personal board needs to be available again.
        await edit();
        await picker.locator("[name=suspended]").press("Space");
        await save();
      } else {
        const human = await page.evaluate(() => db.accounts[0].id);
        await picker.locator("select").selectOption(human);
        assert.match(await picker.innerText(), /Manual selection available/);
      }
      assert.match(await picker.locator("[data-summary]").innerText(), /Uses existing board permissions. No extra tools or data access/);
      // Exercise the renderer against an independently approved revision, then
      // withdraw it. This fixture stays in the page and never reaches storage.
      await picker.evaluate(el => {
        const current = task();
        const proof = { owner: 0, type: current.type, project: current.p };
        db.accounts.push({ name: "Independent reviewer", id: "fixture", role: "reviewer" });
        db.tasks.push({ ...current, id: -99, owner: 0, s: 3, decision: "Approved",
          events: [[db.accounts.length - 1, "Approved", "today", "decision", proof]] });
        el.draw(db.accounts[0].id);
      });
      assert.match(await picker.locator("[data-summary]").innerText(), /1 independently approved .* task in this project/);
      if (!personal) {
        for (const key of ["My harness", "Veritas"]) {
          await picker.locator("select").selectOption(key);
          const summary = await picker.locator("[data-summary]").innerText();
          assert.match(summary, /No independently approved/);
          assert.match(summary, /grants no tools/);
          assert.match(summary, /board context and recent messages/);
        }
      }
      await picker.evaluate(el => {
        db.accounts.pop();
        db.tasks.pop();
        el.draw(db.accounts[0].id);
      });
      assert.match(await picker.locator("[data-summary]").innerText(), /No independently approved/);
      await picker.getByRole("button", { name: "Assign owner" }).press("Enter");
      await synced(page);
      assert.equal(await page.evaluate(() => task().owner), 0);
      assert.ok(!(await page.evaluate(() => task().executor)));
      await page.reload();
      await page.waitForSelector("header");
      assert.equal(await page.evaluate(() => task().owner), 0);
      assert.ok(!(await page.evaluate(() => task().executor)));
      assert.equal(await page.evaluate(() => db.helperProfiles[0].suspended), !personal);
      assert.equal(
        await page.evaluate(() => db.helperProfiles[0].limits),
        "Use public drafts only.",
      );
    },
  );

test("Helper eligibility across reviewer, workload, route and budget combinations", () => {
  for (const key of ["Veritas", "My harness"]) {
    for (const reviewer of [-1, ...accounts.keys()]) {
      for (let mask = 0; mask < 32; mask++) {
        const [budgetHold, suspended, busy, loaded, disabled] =
          [1, 2, 4, 8, 16].map(bit => Boolean(mask & bit));
        const routes = disabled ? [] : [key];
        const queue = { busy: busy ? [key] : [] };
        const target = { ...task, reviewer };
        const board = {
          ...fresh(),
          tasks: [target],
          helperProfiles: [
            { ...profile, key, budgetHold, suspended },
            { ...profile, suspended },
          ],
        };
        if (loaded) board.tasks.push({ ...task, id: 2, executor: key, owner: 1 });
        const choices = helperChoices(board, target, accounts, routes, queue);
        const agent = choices.find(c => c.agent && c.key === key);
        const human = choices.find(c => c.slot === 1);
        assert.ok(agent.declared && human.declared);
        assert.equal(agent.matched, mask === 0);
        assert.equal(human.matched, !suspended && !loaded && reviewer !== 1);
        assert.deepEqual(choices.filter(c => !c.agent).map(c => c.slot).sort(), [0, 1]);
        for (const change of [{ executor: key }, { checks: [["Verify", false, key]] }]) {
          const next = { ...board, tasks: [{ ...target, ...change }, ...board.tasks.slice(1)] };
          const denied = assignmentError(board, next, accounts, routes, accounts[0], queue);
          if (mask) assert.match(denied, /available/);
          else assert.equal(denied, undefined);
        }
      }
    }
  }
});
