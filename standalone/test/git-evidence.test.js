import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { mkdtempSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { backupWorkspace } from "../store.js";
import { resolveCommit } from "../git-evidence.js";

function repository(t, committed = "2026-01-05T17:45:20-06:00") {
  const dir = mkdtempSync(join(tmpdir(), "vk-git-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "private-repository");
  const git = (args, input) =>
    execFileSync("git", args, {
      input,
      encoding: "utf8",
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Demo",
        GIT_COMMITTER_NAME: "Demo",
        GIT_COMMITTER_EMAIL: "demo@localhost",
        GIT_AUTHOR_EMAIL: "demo@localhost",
        GIT_AUTHOR_DATE: "2025-06-10T18:00:00+01:00",
        GIT_COMMITTER_DATE: committed,
      },
    }).trim();
  git(["init", "--quiet", "--object-format=sha1", root]);
  git([
    "-C",
    root,
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "private message",
  ]);
  const hash = git(["-C", root, "rev-parse", "HEAD"]);
  return {
    root,
    hash,
    object: (input) => git(["-C", root, "hash-object", "-w", "--stdin"], input),
  };
}
test("Exact commit, original committer offset, ambiguity, wrong type and moved checkout", async (t) => {
  const { root, hash, object } = repository(t);
  assert.match((await resolveCommit(undefined, hash)).error, /No repository/);
  for (const ref of [hash, hash.slice(0, 9).toUpperCase()])
    assert.deepEqual(await resolveCommit(root, ref), {
      hash,
      date: "2026-01-05T17:45:20-06:00",
    });
  const utc = repository(t, "2025-01-06T01:02:03Z");
  assert.deepEqual(await resolveCommit(utc.root, utc.hash), {
    hash: utc.hash,
    date: "2025-01-06T01:02:03+00:00",
  });
  const blobs = new Map();
  for (let i = 0; i < 65537; i++) {
    const body = String(i),
      id = createHash("sha1")
        .update("blob " + body.length + "\0" + body)
        .digest("hex")
        .slice(0, 4);
    if (blobs.has(id)) {
      const full = object(body);
      object(blobs.get(id));
      assert.match((await resolveCommit(root, full)).error, /commit object/);
      assert.match((await resolveCommit(root, id)).error, /Ambiguous/);
      break;
    }
    blobs.set(id, body);
  }
  for (const ref of ["HEAD", "--help", "a", "0".repeat(40)])
    assert.ok((await resolveCommit(root, ref)).error);
  renameSync(root, root + "-moved");
  const failed = await resolveCommit(root, hash);
  assert.match(failed.error, /unavailable/);
  assert.ok(!failed.error.includes(root));
});
import { launch, signup, start, synced, watchPage } from "./support.js";
import { mkdir, readFile } from "node:fs/promises";
test("Local link, inspect, copy and audited unlink with no status or path disclosure", async (t) => {
  const { root, hash } = repository(t);
  const server = await start({
    VERITAS_GIT_REPOSITORIES: JSON.stringify({
      0: { path: root, github: "sample/project" },
    }),
  });
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  watchPage(t, page);
  await signup(page, server.url);
  await page.click("header [data-a=new]");
  await page.fill(".screen [name=title]", "Check release notes");
  await page.click(".screen button.primary");
  await synced(page);
  await page.evaluate(() => switchSection("Git"));
  const enter = async () => {
    await page.fill("[name=ref]", hash.slice(0, 9));
    await page.press("[name=ref]", "Enter");
  };
  await enter();
  const copy = page.locator('[data-a="copyCommit:0"]');
  await copy.waitFor();
  const state = await page.evaluate(() => api("state"));
  assert.ok(!JSON.stringify(state).includes(root));
  assert.ok(!JSON.stringify(state).includes("private message"));
  assert.equal(state.shared.tasks[0].s, 0);
  assert.equal(
    await page.locator('a[href*="github.com/sample/"]').getAttribute("href"),
    "https://github.com/sample/project/commit/" + hash,
  );
  assert.equal(await page.locator("code[title='" + hash + "']").innerText(), hash.slice(0, 12));
  async function verifyCopies(stage) {
    const download = page.waitForEvent("download");
    await page.evaluate(() => exportCopy(db));
    const file = await (await download).path();
    const backup = join(root + "-moved", stage + (process.env.VERITAS_TEST_NATIVE ? ".sqlite" : ".json"));
    if (process.env.VERITAS_TEST_NATIVE) {
      // Exercise SQLite's online copy here. Operator backup and restore have separate fixtures.
      const { DatabaseSync, backup: copy } = await import("node:sqlite");
      const db = new DatabaseSync(join(server.dir, "veritas-rust.sqlite"), { readOnly: true });
      try {
        await copy(db, backup);
      } finally {
        db.close();
      }
    } else {
      backupWorkspace(server.dir, backup);
    }
    for (const path of [file, backup]) {
      const raw = await readFile(path, "utf8");
      assert.ok(raw.includes(hash));
      assert.ok(!raw.includes(root));
      assert.ok(!raw.includes("private message"));
    }
  }
  await copy.press("Enter");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), hash);
  assert.equal(
    await page.evaluate(async () => {
      const state = await api("state");
      state.shared.tasks[0].commits = [];
      try {
        await api("save", {
          ...state,
          name: db.people[me],
          data: { ...state.prefs, ...state.shared },
        });
      } catch (e) {
        return e.status;
      }
    }),
    403,
  );
  for (const [name, width] of [
    ["desktop", 1440],
    ["phone", 320],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    if (name === "phone") {
      await page.evaluate(() => action("theme"));
      await synced(page);
    }
    await copy.waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.evaluate(
      await readFile("node_modules/axe-core/axe.min.js", "utf8"),
    );
    assert.deepEqual(
      await page.evaluate(async () =>
        (
          await axe.run(document, {
            runOnly: {
              type: "tag",
              values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
            },
          })
        ).violations.map((v) => v.id),
      ),
      [],
    );
    if (process.env.GIT_SHOTS) {
      await mkdir(process.env.GIT_SHOTS, { recursive: true });
      await page.screenshot({
        path: join(process.env.GIT_SHOTS, name + ".png"),
      });
    }
  }
  await page.evaluate(() => switchSection("Results"));
  const developer = page.locator(".verification details").filter({ hasText: "Developer details" });
  const commit = developer.locator("code");
  assert.equal(await commit.isVisible(), false);
  await developer.locator("summary").press("Enter");
  assert.equal(await commit.innerText(), hash.slice(0, 12));
  assert.equal(await commit.getAttribute("title"), hash);
  await page.evaluate(() => switchSection("Git"));
  renameSync(root, root + "-moved");
  await enter();
  await page.getByText(/Repository unavailable/).waitFor();
  await verifyCopies("linked");
  const destination = "https://github.com/sample/project/commit/" + hash;
  await page.context().route("https://github.com/**", route =>
    route.fulfill({ contentType: "text/html", body: "Commit" }));
  const popup = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open on GitHub" }).click();
  const tab = await popup;
  await tab.waitForURL(destination);
  assert.equal(await tab.evaluate(() => window.opener), null);
  await tab.close();
  assert.equal(await page.evaluate(() => task().s), 0);
  await page.locator('[data-a="unlinkCommit:0"]').press("Enter");
  await page.getByText("No commits linked.").waitFor();
  await synced(page);
  await verifyCopies("unlinked");
  const item = await page.evaluate(() => task());
  assert.equal(item.s, 0);
  assert.deepEqual(item.commits, []);
  assert.deepEqual(
    item.events.filter((e) => e[3] === "git").map((e) => e[1]),
    ["Linked commit " + hash, "Unlinked commit " + hash],
  );
});
