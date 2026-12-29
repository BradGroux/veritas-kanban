import test from "node:test";
import assert from "node:assert/strict";
import {
  parseIssues,
  previewIssues,
  applyIssues,
  rollbackCandidates,
} from "../public/imports.js";
const board = { projects: ["First", "Second"], tasks: [] };
test("Jira CSV headers, quoted text, missing keys, explicit remapping and repeated exports", () => {
  const src = parseIssues(
    "jira",
    '\uFEFFSummary,Issue key\r\n"Fix ""A"",\nthen B ☕",OPS-1\r\nMissing,\r\nAgain,OPS-1\r\nInvalid',
  );
  const rows = previewIssues(board, 0, src);
  assert.equal(rows[0].title, 'Fix "A",\nthen B ☕');
  assert.equal(rows[0].ref.externalId, "OPS-1");
  assert.match(rows[1].error, /ID/);
  assert.equal(rows[2].duplicate, true);
  assert.match(rows[3].error, /Column/);
  const other = parseIssues("jira", "Ticket,Name\na,b");
  assert.throws(() => previewIssues(board, 0, other), /Map/);
  assert.equal(previewIssues(board, 0, other, [0, 1])[0].title, "b");
  const imported = { ...board, tasks: [{ p: 0, importRef: rows[0].ref }] };
  assert.equal(previewIssues(imported, 0, src)[0].duplicate, true);
  assert.equal(previewIssues(imported, 1, src)[0].duplicate, false);
  const linear = parseIssues(
    "linear",
    "\uFEFFID,Title,Status\nOPS-1,Préparer 🍵,Unknown\nOPS-1,Again,\na,,",
  );
  const result = previewIssues(imported, 0, linear);
  assert.deepEqual(
    result.map((r) => r.duplicate),
    [false, true, undefined],
  );
  assert.equal(result[0].title, "Préparer 🍵");
  assert.match(result[2].error, /title/);
});
test("Repository scope, same numbers, unsupported records, invalid input and size limits", () => {
  const item = { number: 5, title: "Bug" };
  const src = parseIssues(
    "github",
    JSON.stringify([
      item,
      { ...item, repository_url: "https://api.github.com/repos/Org/Second" },
      { ...item, repository: { nameWithOwner: "Org/First" } },
      { ...item, pull_request: {} },
      null,
      {},
      1,
    ]),
  );
  const rows = previewIssues(board, 0, src, src.mapping, "org/first");
  assert.deepEqual(
    rows.slice(0, 3).map((r) => r.duplicate),
    [false, false, true],
  );
  assert.equal(rows[1].ref.repo, "org/second");
  assert.ok(rows.slice(3).every((r) => r.error));
  assert.ok(previewIssues(board, 0, src)[0].error);
  for (const raw of [
    "{",
    "{}",
    "[]",
    JSON.stringify(Array(501).fill(item)),
    "x".repeat(1048577),
  ])
    assert.throws(() => parseIssues("github", raw));
  for (const raw of ['a,b\nc,"d', 'a,b\nc,"d"x', 'a,b\nx"y,z', "a,b\nx,\0"])
    assert.throws(() => parseIssues("jira", raw));
});

import { credentials, launch, signup, start, synced } from "./support.js";
import { mkdir, readFile } from "node:fs/promises";
for (const personal of [true, false])
  test(
    "Review, cancel, apply and selectively undo in " +
      (personal ? "offline personal" : "shared"),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: personal ? 390 : 1440, height: 850 },
        colorScheme: personal ? "dark" : "light",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      page.setDefaultTimeout(5000);
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
        await page.evaluate(async () => {
          await navigator.serviceWorker.ready;
        });
        await page.reload();
        await page.waitForSelector("header");
        await page.context().setOffline(true);
      } else await signup(page, host.url);
      const startImport = async () => {
        await page.keyboard.press("Alt+p");
        await page.click(".import-start");
        await page.waitForSelector(".issue-import");
      };
      const q = (s) => page.locator(".issue-import " + s);
      const preview = () => q("#preview-import").click();
      const apply = async () => {
        await q("#apply-import").click();
        await q("#cancel-import").filter({ hasText: "Done" }).waitFor();
      };
      const close = () => q("#cancel-import").click();
      const csv =
        "Issue key,Summary\nA-1,<b>Literal</b>\nA-2,Review plan\nA-1,Again\n,Missing";
      await startImport();
      await q("textarea").fill(csv);
      await preview();
      assert.equal(
        await q("#summary").textContent(),
        "2 new · 1 duplicate · 1 invalid",
      );
      assert.equal(await q("#rows b").count(), 0);
      await close();
      assert.equal(await page.evaluate(() => db.tasks.length), 0);
      await startImport();
      await q("[name=file]").setInputFiles({
        name: "items.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      });
      await page.waitForFunction(
        () => document.querySelector(".issue-import textarea").value.length > 0,
      );
      await preview();
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      assert.deepEqual(
        await page.evaluate(async () => {
          const { violations } = await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          });
          return violations.map((v) => v.id);
        }),
        [],
      );
      const modal = page.locator(".issue-import");
      assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
      if (process.env.IMPORT_DIR) {
        await mkdir(process.env.IMPORT_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.IMPORT_DIR +
            "/" +
            (personal ? "phone" : "desktop") +
            ".png",
        });
      }
      await apply();
      assert.match(await q("#summary").innerText(), /2 imported/);
      await close();
      await page.reload();
      await page.waitForSelector("header");
      assert.equal(await page.evaluate(() => db.tasks.length), 2);
      await startImport();
      await q("textarea").fill(csv);
      await preview();
      assert.equal(
        await q("#summary").innerText(),
        "0 new · 3 duplicate · 1 invalid",
      );
      await q("#sources summary").click();
      await q("[name=format]").selectOption("linear");
      await q("textarea").fill("Number,Label\nA-1,Linear issue");
      await preview();
      await q("#mapping select").first().selectOption("0");
      await q("#mapping select").last().selectOption("1");
      await apply();
      await close();
      await startImport();
      await q("[name=format]").selectOption("github");
      await q("[name=repo]").fill("org/one");
      await q("textarea").fill(
        '[{"number":1,"title":"Check docs"},{"number":1,"repository":"org/two","title":"Check issues"}]',
      );
      await preview();
      await apply();
      await close();
      await page.evaluate(() => {
        db.tasks[0].title = "Updated manually";
        commit();
      });
      await synced(page);
      await startImport();
      await q("textarea").fill("Issue key,Summary\nA-1,Source edit\nA-2,New plan\nA-3,New task");
      await q("#preview-import").press("Enter");
      const report = await q("#rows").innerText();
      assert.match(report, /Title conflict/);
      assert.match(report, /Original · <b>Literal<\/b>/);
      assert.match(report, /VK-1 now · Updated manually/);
      assert.match(report, /Incoming · Source edit/);
      assert.match(report, /Proposed title edit/);
      assert.equal(await q("#apply-import").innerText(), "Import 1 task");
      assert.ok(await q("#rows").evaluate(el => el.scrollWidth <= el.clientWidth));
      await close();
      await startImport();
      assert.deepEqual(
        await q("#past .bar > span").evaluateAll(rows => rows.map(row => row.textContent.split(" · ")[0])),
        ["GitHub JSON", "Linear CSV", "Jira CSV"],
      );
      await q("#past button").last().click();
      assert.equal(
        await q("#summary").innerText(),
        "1 to archive · 1 preserved",
      );
      await apply();
      await close();
      await page.reload();
      await page.waitForSelector("header");
      assert.deepEqual(
        await page.evaluate(() =>
          db.tasks.map((t) => [t.importRef.origin, t.bin, t.title]),
        ),
        [
          ["jira", "", "Updated manually"],
          ["jira", "archive", "Review plan"],
          ["linear", "", "Linear issue"],
          ["github", "", "Check docs"],
          ["github", "", "Check issues"],
        ],
      );
    },
  );

test("A dropped save response reuses the exact import and reports the committed IDs", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await signup(page, host.url);
  await page.keyboard.press("Alt+p");
  await page.click(".import-start");
  await page.fill(
    ".issue-import textarea",
    "Issue key,Summary\nVK-99,Inspect counts",
  );
  await page.click("#preview-import");
  const sent = [];
  await page.route("**/api/save", async (route) => {
    sent.push(route.request().postDataJSON().mutation);
    if (sent.length === 1) {
      const res = await route.fetch();
      assert.equal(res.status(), 200);
      return route.abort();
    }
    return route.continue();
  });
  await page.click("#apply-import");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.waitForSelector('#summary:has-text("1 imported")');
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  await page.reload();
  await page.waitForSelector("header");
  assert.equal(await page.evaluate(() => db.tasks.length), 1);
  const rejected = await page.evaluate(async () => {
    const data = structuredClone(db);
    const send = async () => {
      try {
        await api("save", {
          revision: session.revision,
          version: session.version,
          data,
          name: db.people[me],
        });
        return 200;
      } catch (e) {
        return e.status;
      }
    };
    data.tasks.push({ ...data.tasks[0], id: 2 });
    const duplicate = await send();
    data.tasks.pop();
    data.tasks[0].importRef.externalId = "replaced";
    return [duplicate, await send()];
  });
  assert.deepEqual(rejected, [400, 400]);
});

test("Undo excludes edited, linked and unrelated work even when the destination changes", () => {
  const db = structuredClone(board);
  const source = parseIssues("linear", "ID,Title\n1,A\n2,B\n3,C\n4,D");
  const batch = crypto.randomUUID();
  const rows = applyIssues(db, 0, source, source.mapping, "", batch);
  rows[0].title = "Keep";
  rows[1].links = [{ kind: "related", v: 1, target: rows[2].id }];
  applyIssues(db, 1, source, source.mapping, "", crypto.randomUUID());
  assert.deepEqual(
    rollbackCandidates(db, batch, 0).map((t) => t.id),
    [4],
  );
  assert.deepEqual(rollbackCandidates(db, batch, 1), []);
});

test("Issue import ignores foreign people, agent routes and task relationships", () => {
  const foreign = crypto.randomUUID();
  const source = parseIssues(
    "github",
    JSON.stringify([
      {
        number: 7,
        title: "Local review",
        owner: 0,
        reviewer: 0,
        assignee: { login: "sam" },
        watchers: [foreign],
        executor: "My harness",
        links: [{ v: 1, target: 1, kind: "related" }],
      },
    ]),
  );
  const local = { ...board, tasks: [{ id: 1, p: 0, owner: 0 }] };
  const [task] = applyIssues(
    local,
    0,
    source,
    source.mapping,
    "org/repo",
    crypto.randomUUID(),
  );
  assert.equal(task.owner, -1);
  assert.equal(task.reviewer, -1);
  for (const field of ["watchers", "executor", "links"])
    assert(!Object.hasOwn(task, field));
  assert.deepEqual(local.tasks[0], { id: 1, p: 0, owner: 0 });
});

for (const [origin, source, references] of [
  [
    "linear",
    "\uFEFFID,Title,Status,Labels\nDEV-3,Déploiement,Done,live",
    [["DEV-3", ""]],
  ],
  [
    "github",
    JSON.stringify([
      { number: 3, title: "Release", repository: "Org/Web" },
      { number: 3, title: "Release", repository: "Org/Mac" },
    ]),
    [
      ["3", "org/web"],
      ["3", "org/mac"],
    ],
  ],
])
  test(
    origin + " offline import retains provenance across retry and rollback",
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(host.url + "/?personal");
      await page.waitForSelector("header");
      await synced(page);
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.context().setOffline(true);
      const q = (s) => page.locator(".issue-import " + s);
      const review = async () => {
        await page.reload();
        await page.waitForSelector("header");
        await page.keyboard.press("Alt+p");
        await page.click(".import-start");
        await q("[name=format]").selectOption(origin);
        await q("textarea").fill(source);
        await q("#preview-import").click();
        return q("#summary").innerText();
      };
      const apply = async () => {
        await q("#apply-import").click();
        await q("#cancel-import").filter({ hasText: "Done" }).waitFor();
        await synced(page);
      };
      const check = async (bin) =>
        assert.deepEqual(
          await page.evaluate(() =>
            db.tasks.map((t) => [
              t.importRef.externalId,
              t.importRef.repo,
              t.s,
              t.bin,
            ]),
          ),
          references.map((ref) => [...ref, 0, bin]),
        );
      assert.equal(
        await review(),
        references.length + " new · 0 duplicate · 0 invalid",
      );
      await apply();
      const repeated =
        "0 new · " + references.length + " duplicate · 0 invalid";
      assert.equal(await review(), repeated);
      await check("");
      await q("#past button").click();
      assert.equal(
        await q("#summary").innerText(),
        references.length + " to archive · 0 preserved",
      );
      await apply();
      assert.equal(await review(), repeated);
      await check("archive");
    },
  );

import { storage } from "../store.js";

test("Changing import destination recomputes preview and demotion blocks apply", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const store = storage(host.dir);
  t.after(() => store.close());
  const owner = await store.auth("setup", credentials);
  const user = store.session(owner.key);
  const { code } = store.admin(user, "invite", { label: "Editor" });
  const editor = await store.auth("join", { ...credentials, username: "editor", code });
  const data = {
    ...store.read(user).prefs,
    projects: ["Alpha", "Beta"], types: ["Content"], templates: [], messages: [], tasks: [],
  };
  const csv = "Issue key,Summary\nOPS-1,<b>Inspect</b>\n,Missing\nOPS-2,Second";
  applyIssues(data, 0, parseIssues("jira", csv), undefined, "", crypto.randomUUID());
  store.write(user, { ...store.read(user), data, name: user.name });
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(host.url);
  await page.fill("[name=username]", "editor");
  await page.fill("[name=password]", credentials.password);
  await page.click(".gate .primary");
  await page.waitForSelector("header");
  const before = store.read(store.session(owner.key)).shared.tasks;
  assert.equal(before.length, 2);
  await page.keyboard.press("Alt+p");
  await page.click(".import-start");
  const panel = page.locator(".issue-import");
  const destination = panel.locator("[name=destination]");
  await destination.selectOption("0");
  await panel.locator("textarea").fill(csv + "\nOPS-3,Third");
  await panel.locator("#preview-import").click();
  assert.equal(await panel.locator("#summary").textContent(), "1 new · 2 duplicate · 1 invalid");
  assert.equal(await panel.locator("#mapping select").count(), 2);
  assert.match(await panel.locator("#rows").textContent(), /Row 2 · Missing/);
  assert.equal(await panel.locator("#rows b").count(), 0);
  await destination.selectOption("1");
  const apply = panel.locator("#apply-import");
  assert.equal(await panel.locator("#summary").textContent(), "3 new · 0 duplicate · 1 invalid");
  // Simulate a live board refresh while a read-only comparison remains on screen.
  const prior = await page.evaluate(() => session.revision++);
  await apply.click();
  await panel.getByText("Workspace changed. Preview again.").waitFor();
  await page.evaluate(revision => { session.revision = revision; }, prior);
  await panel.getByRole("button",{name:"Refresh preview"}).press("Enter");
  assert.equal(await apply.innerText(),"Import 3 tasks");
  assert.deepEqual(store.read(store.session(owner.key)).shared.tasks, before);
  await page.route("**/api/save", async route => {
    store.admin(user, "role", { id: editor.actor, role: "viewer" });
    await route.continue();
  });
  const saved = page.waitForResponse("**/api/save");
  await apply.click();
  assert.equal((await saved).status(), 409);
  await apply.waitFor({ state: "hidden" });
  assert.deepEqual(store.read(store.session(owner.key)).shared.tasks, before);
});
