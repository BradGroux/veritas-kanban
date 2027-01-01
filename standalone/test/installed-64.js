// Explicit rehearsal using the installed Mac app or a pinned container with fictional data.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compareSource } from "../compare-64.js";
import { inspectBundle, tables } from "../migration-check.js";
import { storage } from "../store.js";
import { start, launch, synced, signup, credentials, readPrivateFixture } from "./support.js";
import { test } from "node:test";
import { webkit } from "playwright";
const image = process.env.VERITAS_TEST_64_IMAGE;
test(`${image ? "Container" : "Installed"} 6.4 export, rollback and 7.0 personal and team imports`, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "veritas-upgrade-"));
  let root = mkdtempSync(join(temp, "source-"));
  const native = process.env.VERITAS_TEST_NATIVE;
  const nativeRecovery = native ? await import("../../scripts/rust-reference/installed-64-native.mjs") : undefined;
  const priorTrees = [];
  let nativeBefore;
  let oldNativeCookie;
  const nativeBaseline = join(temp, "native-before-cutover");
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const fixture = async (base) => {
    const { SqliteDatabase } = await import(
      base + "/storage/sqlite/database.js"
    );
    const { SqliteTaskRepository } = await import(
      base + "/storage/sqlite/task-repository.js"
    );
    const { SqlitePortabilityService } = await import(
      base + "/services/sqlite-portability-service.js"
    );
    const { AttachmentService } = await import(base + "/services/attachment-service.js");
    const files = new AttachmentService({
      attachmentsDir: process.cwd() + "/tasks/attachments",
      archiveAttachmentsDir: process.cwd() + "/tasks/archive-attachments",
    });
    const sqlitePath = process.cwd() + "/fiction.sqlite";
    const db = new SqliteDatabase({ databasePath: sqlitePath });
    db.open();
    const repo = new SqliteTaskRepository(db);
    const date = "2026-01-01T00:00:00Z";
    for (const [index, [id, title, project]] of [
      ["task_article", "Check accessibility", "Editorial"],
      ["task_api", "Verify pagination", "Software"],
      ["task_web", "Test infinite scroll", "Software"],
      ["task_old", "Review outline", "Editorial"],
    ].entries()) {
      // Use the same display name on two tasks, with distinct bytes and stored names.
      const attachments = [];
      if (id === "task_web" || id === "task_old") {
        const buffer = Buffer.from("Release notes · " + id + "\n");
        attachments.push(await files.saveAttachment(id, {
          originalname: "notes.txt",
          mimetype: "text/plain",
          size: buffer.length,
          buffer,
        }));
      }
      await repo.create({
        attachments,
        id,
        title,
        project,
        agent: "auto",
        status: ["in-progress", "todo", "blocked", "done"][index],
        type: "task",
        priority: ["critical", "high", "medium", "low"][index],
        created: date,
        updated: date,
        description:
          "Fictional upgrade check · " + id + "\nConfirm café pricing",
        subtasks: [{ id: "s1", title: "Prepare " + title, completed: true }],
        verificationSteps: [
          { id: "v1", description: "Verify " + title, checked: index === 3 },
        ],
        timeTracking: { totalSeconds: 61 * (index + 1), entries: [] },
        comments: [
          { id: "c1", timestamp: date, author: "Sam", text: "Check " + id },
        ],
        ...(id === "task_web" ? { blockedBy: ["task_api"] } : {}),
      });
    }
    const sql = db.getConnection();
    for (const role of ["owner", "admin", "member", "reviewer", "read-only", "agent"]) {
      for (const status of ["active", "disabled"]) {
        const id = "fixture-" + role + "-" + status;
        sql.prepare("INSERT INTO users(id, display_name, created_at, updated_at) VALUES(?,?,?,?)")
          .run(id, id, date, date);
        sql.prepare("INSERT INTO workspace_memberships(workspace_id,user_id,role,status,disabled_at,created_at,updated_at) VALUES('local',?,?,?,?,?,?)")
          .run(id, role, status, status === "disabled" ? date : null, date, date);
      }
    }
    for (const key of ["custom-release", "custom-review"]) {
      sql.prepare("INSERT INTO app_config_documents(key,document_json,created_at,updated_at) VALUES(?,?,?,?)")
        .run(key, JSON.stringify({provider:key,enabled:true}), date, date);
    }
    const profiles = ["amp", "gemini", "codex-cloud", "ollama-local", "ollama-cloud", "lm-studio-local"];
    const agents = profiles.map((provider, index) => ({
      type: provider, provider, name: provider, command: "fixture-only",
      args: ["--fixture"], enabled: index % 2 === 0, model: "fixture-" + index,
    }));
    sql.prepare("INSERT INTO app_config_documents(key,document_json,created_at,updated_at) VALUES('app_config',?,?,?)")
      .run(JSON.stringify({ agents, defaultAgent: "gemini" }), date, date);
    await repo.archive("task_old");
    await files.archiveAttachments("task_old");
    await repo.moveToBacklog("task_api");
    db.close();
    const service = new SqlitePortabilityService();
    await service.exportSqliteBackup({
      sqlitePath,
      outputDir: "scope",
      workspaceId: "local",
    });
    await service.exportSqliteBackup({ sqlitePath, outputDir: "full" });
    await service.importSqliteBackup({
      bundleDir: "full",
      sqlitePath: process.cwd() + "/restore.sqlite",
    });
    await service.exportSqliteBackup({
      sqlitePath: process.cwd() + "/restore.sqlite",
      outputDir: "restored",
    });
    // The read-only exporter can leave WAL sidecars. Capture a consistent
    // standalone copy inside each environment before moving any files.
    const { DatabaseSync } = await import("node:sqlite");
    for (const file of ["fiction.sqlite", "restore.sqlite"]) {
      const source = new DatabaseSync(file, { readOnly: true });
      try {
        source.prepare("VACUUM INTO ?").run(file + ".offline");
      } finally {
        source.close();
      }
    }
  };
  if (image) {
    // A new anonymous volume supplies WAL-compatible storage. Never attach a user volume.
    assert.match(image, /^sha256:[0-9a-f]{64}$/);
    const docker = (...args) =>
      execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
    const id = docker(
      "create",
      "--pull=never",
      "--network=none",
      "-v",
      "/app/data",
      "-w",
      "/app/data",
      "-e",
      "HOME=/app/data",
      "-e",
      "VERITAS_DATA_DIR=/app/data",
      "-e",
      "NODE_ENV=test",
      image,
      "node",
      "--input-type=module",
      "-e",
      "await (" + fixture.toString() + ")('file:///app/server/dist')",
    );
    t.after(() => docker("rm", "-fv", id));
    docker("start", "-a", id);
    assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", id), "0");
    for (const dir of ["tasks", "scope", "full", "restored", "fiction.sqlite.offline", "restore.sqlite.offline"])
      docker("cp", id + ":/app/data/" + dir, join(root, dir));
    if (native) {
      const preserved = join(temp, "container-extract");
      const working = join(temp, "container-working");
      cpSync(root, preserved, { recursive: true });
      cpSync(preserved, working, { recursive: true });
      priorTrees.push([root, preserved]);
      root = working;
    }
  } else {
    const app = execFileSync(
      "swift",
      [
        "-e",
        'import AppKit; print(NSWorkspace.shared.urlForApplication(withBundleIdentifier:"io.digitalmeld.veritas-kanban")?.path ?? "")',
      ],
      { encoding: "utf8" },
    ).trim();
    assert.ok(
      app.endsWith(".app"),
      "Install the 6.4.0 Mac app before running this explicit rehearsal.",
    );
    assert.equal(
      execFileSync(
        "plutil",
        [
          "-extract",
          "CFBundleShortVersionString",
          "raw",
          join(app, "Contents/Info.plist"),
        ],
        { encoding: "utf8" },
      ).trim(),
      "6.4.0",
    );
    const dist = pathToFileURL(
      join(app, "Contents/Resources/server/dist"),
    ).href;
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "await (" + fixture.toString() + ")(" + JSON.stringify(dist) + ")",
      ],
      {
        cwd: root,
        env: {
          HOME: root,
          TMPDIR: root,
          DATA_DIR: root,
          VERITAS_DATA_DIR: root,
          NODE_ENV: "test",
        },
        timeout: 30000,
      },
    );
    // Restore the whole stopped installation independently of the 40 exported tables.
    const backup = join(temp, "backup");
    const recovered = join(temp, "recovered");
    cpSync(root, backup, { recursive: true });
    cpSync(backup, recovered, { recursive: true });
    priorTrees.push([root, backup]);
    const proof = execFileSync(process.execPath, [
      join(import.meta.dirname, "../../scripts/compare-64-restore.mjs"), root, recovered,
    ], { encoding: "utf8" });
    assert.ok(JSON.parse(proof).matchedFiles > 0);
    t.diagnostic("Independent 6.4 recovery tree " + proof.trim());
    root = recovered;
    // Open the recovered database with the installed 6.4 service, not the backup.
    execFileSync(process.execPath, ["--input-type=module", "-e", `
      const { SqlitePortabilityService } = await import(${JSON.stringify(dist + "/services/sqlite-portability-service.js")});
      await new SqlitePortabilityService().exportSqliteBackup({
        sqlitePath: process.cwd() + "/fiction.sqlite", outputDir: "reopened",
      });
    `], {
      cwd: root,
      env: { HOME: root, TMPDIR: root, DATA_DIR: root, VERITAS_DATA_DIR: root, NODE_ENV: "test" },
      timeout: 30000,
    });
    compareSource(join(root, "fiction.sqlite.offline"), join(root, "reopened"), join(root, "scope"));
  }
  const source = compareSource(join(root, "fiction.sqlite.offline"), join(root, "full"), join(root, "scope"));
  assert.equal(source.workspaces, 1);
  assert.equal(source.tablesPerExport, 40);
  // Cross-check both directions. A restored export can agree with its own
  // database while silently losing a value present in the original.
  compareSource(join(root, "fiction.sqlite.offline"), join(root, "restored"), join(root, "scope"));
  compareSource(join(root, "restore.sqlite.offline"), join(root, "full"), join(root, "scope"));
  const scoped = inspectBundle(join(root, "scope"));
  assert.equal(scoped.tasks, 4);
  for (const item of Object.values(scoped.inventory)) {
    assert.equal(item.rows, item.records.length);
    assert.ok(
      item.records.every(
        (r, i) => r.index === i && r.fields.length && r.disposition,
      ),
    );
  }
  const rows = (folder, table) =>
    JSON.parse(
      readFileSync(join(root, folder, "data/sqlite", table + ".json")),
    );
  assert.equal(scoped.attachmentMetadata, 2);
  assert.equal(scoped.attachmentRows, 2);
  const files = new Map();
  for (const id of ["task_web", "task_old"]) {
    const folder = id === "task_old" ? "archive-attachments" : "attachments";
    const row = rows("scope", "task_attachments").find((a) => a.task_id === id);
    assert.equal(row.original_name, "notes.txt");
    const path = join(root, "tasks", folder, id, row.filename);
    const bytes = readFileSync(path);
    assert.deepEqual(bytes, Buffer.from("Release notes · " + id + "\n"));
    assert.equal(bytes.length, row.size_bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), row.sha256);
    files.set(id, { path, row, bytes: bytes.toString("base64") });
  }
  function checkFiles(tasks) {
    for (const [id, { bytes }] of files) {
      const task = tasks.find((task) => task.legacyId === id);
      assert.deepEqual(task.sources, [{ name: "notes.txt", bytes }]);
    }
    assert.equal(tasks.flatMap((task) => task.sources ?? []).length, files.size);
  }
  for (const table of tables)
    assert.deepEqual(rows("full", table), rows("restored", table), table);
  for (const dir of ["full", "restored", "scope"]) {
    const memberships = rows(dir, "workspace_memberships").filter(x => x.user_id.startsWith("fixture-"));
    assert.equal(memberships.length, 12);
    const configs = rows(dir, "app_config_documents").filter(x => x.key.startsWith("custom-"));
    assert.equal(configs.length, dir === "scope" ? 0 : 2);
    const config = rows(dir, "app_config_documents").find(x => x.key === "app_config");
    if (dir === "scope") assert.equal(config, undefined);
    else {
      const doc = JSON.parse(config.document_json);
      assert.equal(doc.defaultAgent, "gemini");
      assert.deepEqual(doc.agents.map(a => a.provider), [
        "amp", "gemini", "codex-cloud", "ollama-local", "ollama-cloud", "lm-studio-local",
      ]);
      assert.deepEqual(JSON.parse(readFileSync(join(root, dir, "settings/config.json"))), doc);
    }
  }
  const host = await start();
  t.after(() => host.close());
  const browser = process.env.TEST_WEBKIT
    ? await webkit.launch({ executablePath: process.env.TEST_WEBKIT })
    : await launch();
  t.after(() => browser.close());
  for (const personal of [true, false]) {
    const p = await browser.newPage();
    p.setDefaultTimeout(6000);
    if (personal) {
      await p.goto(host.url + "/?personal");
      await p.waitForSelector("header");
      await synced(p);
      await p.waitForFunction(
        () => navigator.serviceWorker.controller !== null,
      );
      await p.context().setOffline(true);
    } else await signup(p, host.url);
    await p.evaluate(() => {
      db.helperProfiles = [{
        key: "Veritas", project: 0, types: [0], maxOpen: 1,
        suspended: true, budgetHold: true, limits: "Keep work local.",
      }];
      save();
    });
    await synced(p);
    const access = () => p.evaluate(() => [
      db.people, db.accounts.map(a => [a.id, a.role]), db.defaultAgent, db.helperProfiles,
    ]);
    const originalAccess = await access();
    await p.keyboard.press("Alt+p");
    await p.click(".migrate-start");
    await p.setInputFiles(".issue-import [name=inventory]", {
      name: "rehearsal.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(scoped)),
    });
    await p.setInputFiles(
      ".issue-import [name=file]",
      join(root, "scope/data/sqlite/tasks.json"),
    );
    await p.waitForFunction(
      () => document.querySelector(".issue-import textarea").value.length > 0,
    );
    await p.setInputFiles(
      ".issue-import [name=attachments]",
      [...files.values()].map((file) => file.path),
    );
    await p.click("#preview-import");
    async function downloadMap(phase) {
      const download = p.waitForEvent("download");
      await p.click("#download-map");
      const map = JSON.parse(
        readFileSync(await (await download).path(), "utf8"),
      );
      assert.equal(map.phase, phase);
      const identity = tables.map(name => [name, scoped.inventory[name].rows, scoped.inventory[name].sha256]);
      assert.equal(map.backupId, createHash("sha256").update(JSON.stringify(identity)).digest("hex"));
      assert.equal(map.sourceWorkspace, "local");
      assert.equal(map.rows.length, scoped.tasks);
      assert.equal(new Set(map.rows.map((r) => r.source)).size, scoped.tasks);
      assert.equal(new Set(map.rows.map((r) => r.target)).size, scoped.tasks);
      for (const [id, { row }] of files) {
        const item = map.rows.find((entry) => entry.source === id);
        assert.deepEqual(item.attachments, [{
          id: row.id,
          storedName: row.filename,
          name: row.original_name,
          sha256: row.sha256,
          disposition: "selected",
        }]);
      }
      return map;
    }
    const preview = await downloadMap("preview");
    assert.equal(await p.isDisabled("#apply-import"), true);
    await p.check("#backup-ready");
    await p.click("#apply-import");
    await p.locator("#cancel-import").filter({ hasText: "Done" }).waitFor();
    const committed = await downloadMap("committed");
    assert.deepEqual(
      committed.rows,
      preview.rows.map((row) => {
        assert.equal(row.disposition, "preview");
        return { ...row, disposition: "imported" };
      }),
    );
    assert.ok(committed.committedRevision > preview.baseRevision);
    await p.reload();
    await p.waitForSelector("header");
    await synced(p);
    const { tasks, projects, types } = await p.evaluate(() => ({
      tasks: db.tasks,
      projects: db.projects,
      types: db.types,
    }));
    assert.deepEqual(await access(), originalAccess);
    assert.equal(tasks.length, 4);
    checkFiles(tasks);
    for (const row of rows("scope", "tasks")) {
      const task = tasks.find((t) => t.legacyId === row.id);
      const source = JSON.parse(row.task_json);
      assert.equal(source.agent, "auto");
      assert.equal(task.owner, -1);
      assert.equal(task.executor ?? null, null);
      const report = committed.rows.find((r) => r.source === row.id);
      assert.equal(report.target, "VK-" + task.id);
      assert.equal(task.title, row.title);
      assert.equal(report.title, row.title);
      assert.equal(projects[task.p], "6.4 · " + row.project);
      assert.equal(report.project, projects[task.p]);
      assert.equal(types[task.type].toLowerCase(), row.type.toLowerCase());
      assert.equal(
        task.priority,
        { critical: 0, high: 1, medium: 2, low: 3 }[row.priority],
      );
      assert.equal(
        task.s,
        { "in-progress": 1, todo: 0, blocked: 0, done: 3 }[row.status],
      );
      assert.equal(report.from, row.status);
      assert.equal(
        report.to,
        {
          "in-progress": "In progress",
          todo: "To do",
          blocked: "To do · blocked",
          done: "Done",
        }[row.status],
      );
      assert.equal(report.area, task.bin || "board");
      assert.equal(
        task.block || "",
        row.status === "blocked" ? "Review 6.4 status · blocked" : "",
      );
      assert.equal(
        task.minutes,
        Math.floor(source.timeTracking.totalSeconds / 60),
      );
      assert.equal(
        task.desc,
        [
          "6.4 · " + row.id + " · " + row.status,
          source.description,
          ...source.comments.map(
            (c) => c.timestamp + " · " + c.author + "\n" + c.text,
          ),
        ].join("\n\n"),
      );
      assert.equal(report.comments, source.comments.length);
      assert.deepEqual(task.checks, [
        ...source.subtasks.map((c) => [c.title, c.completed]),
        ...source.verificationSteps.map((c) => [c.description, c.checked]),
      ]);
      assert.equal(report.checks, task.checks.length);
      const targets = (source.blockedBy || []).map(
        (id) => tasks.find((t) => t.legacyId === id).id,
      );
      assert.deepEqual(
        task.links || [],
        targets.map((target) => ({ v: 1, kind: "dependsOn", target })),
      );
      assert.deepEqual(
        report.dependencies,
        targets.map((id) => "VK-" + id),
      );
      assert.equal(
        task.bin,
        { active: "", backlog: "backlog", archived: "archive" }[
          row.storage_state
        ],
      );
    }
    assert.equal(
      tasks.find((t) => t.legacyId === "task_web").links[0].target,
      tasks.find((t) => t.legacyId === "task_api").id,
    );
    // A migrated project must not inherit the previous project's selected
    // owner, sort, density or layout. Visit every destination twice.
    const destinations = [...new Set(tasks.map(t => t.p))];
    for (const index of [...destinations, ...destinations.slice().reverse()]) {
      await p.evaluate(i => switchProject(i), index);
      await p.waitForFunction(i => p === i && page === "project", index);
      await synced(p);
      const defaults = await p.evaluate(() => [
        view, filter, compactCards(), projectPrefs().tasks ?? 0,
        projectPrefs().sortBy ?? -1, projectPrefs().descending ?? false, db.boardDefaults?.expanded ?? false,
      ]);
      assert.deepEqual(defaults, [0, 0, false, 0, -1, false, false]);
      await p.waitForSelector(".board");
    }
    if (!personal) {
      nativeRecovery?.backupInstalledNative(native, temp, host.dir, nativeBaseline);
      const env = {
        PATH: process.env.PATH,
        PORT: new URL(host.url).port,
        VERITAS_LINK_SESSION: join(root, "operator-session"),
      };
      const run = (args, input = "") =>
        execFileSync(native || process.execPath, native ? args.slice(1) : args, {
          env, input, encoding: "utf8", stdio: "pipe",
        });
      run(["vk.js", "login", credentials.username], credentials.password + "\n");
      const mcp = (calls, denied = false) => {
        const messages = [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "migration", version: "1" },
            },
          },
          { method: "notifications/initialized" },
          { id: 2, method: "tools/list" },
          ...calls.map(([name, args], i) => ({
            id: i + 3,
            method: "tools/call",
            params: { name, arguments: args },
          })),
        ];
        const input = messages.map(m => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n") + "\n";
        const answers = run(["link-client.js", "mcp", "--tasks", "--assignments"], input)
          .trim().split("\n").map(line => JSON.parse(line));
        assert.equal(answers.length, calls.length + 2);
        assert.equal(answers[1].result.tools.length, 6);
        return calls.map((_, i) => {
          const answer = answers.find(r => r.id === i + 3);
          if (denied) {
            assert.equal(answer.result.isError, true);
            assert.match(answer.result.content[0].text, /Task unavailable/);
            return;
          }
          assert.ok(answer.result?.structuredContent, JSON.stringify(answer));
          return answer.result.structuredContent;
        });
      };
      const show = id => JSON.parse(run(["vk.js", "show", String(id)]));
      for (const { source, target } of committed.rows) {
        const task = Number(target.slice(3));
        const original = tasks.find(row => row.legacyId === source);
        const saved = JSON.parse(run(["vk.js", "list"])).data.tasks.find(row => row.id === task);
        assert.equal(saved.legacyId, source);
        assert.equal(saved.title, original.title);
        assert.equal(saved.bin, original.bin);
        assert.equal(saved.owner, -1);
        const reads = [
          ["get_task_fields", { task }],
          ["get_task_assignments", { task }],
          ["list_task_links", { task }],
        ];
        if (original.bin === "archive") {
          assert.throws(() => show(task), /Task unavailable/);
          mcp(reads, true);
          continue;
        }
        const shown = show(task);
        assert.equal(shown.title, original.title);
        assert.equal(Object.hasOwn(shown, "legacyId"), false);
        const [fields, assignments, links] = mcp(reads);
        assert.equal(fields.title, original.title);
        assert.equal(assignments.owner, null);
        assert.equal(assignments.executor, null);
        // Check both views against the committed migration report. The reverse
        // view must keep the edge orientation and name the dependent task.
        const expected = [];
        for (const row of committed.rows) {
          for (const dependency of row.dependencies) {
            if (target !== row.target && target !== dependency) continue;
            const reverse = target === dependency;
            const other = reverse ? row.target : dependency;
            const peer = committed.rows.find(item => item.target === other);
            expected.push({
              v: 1, kind: "dependsOn",
              source: Number(row.target.slice(3)), target: Number(dependency.slice(3)),
              other: Number(other.slice(3)), title: peer.title,
              label: reverse ? "Required by" : "Depends on",
            });
          }
        }
        assert.deepEqual(links.links, expected);
        if (source !== "task_article") continue;
        const title = "Verify keyboard navigation";
        const edit = ["change_task_fields", {
          task, revision: fields.revision, version: fields.version,
          mutation: crypto.randomUUID(), patch: { title },
        }];
        const [receipt, replay] = mcp([edit, edit]);
        assert.deepEqual(replay, receipt);
        assert.equal(show(task).title, title);
        await p.waitForFunction(({ task, title }) =>
          db.tasks.some(row => row.id === task && row.title === title && row.owner === -1),
          { task, title });
      }
      assert.equal(show(tasks.find(row => row.legacyId === "task_article").id).title, "Verify keyboard navigation");
      run(["vk.js", "logout"]);
      if (native) {
        const state = await p.request.get(host.url + "/api/state");
        assert.ok(state.ok());
        nativeBefore = await state.json();
        assert.equal(nativeBefore.shared.tasks.length, scoped.tasks);
        const cookies = await p.context().cookies(host.url);
        assert.ok(cookies.length);
        oldNativeCookie = cookies.map(({ name, value }) => name + "=" + value).join("; ");
      }
    }
    await p.context().close();
  }

  // Recover the actual imported workspace, including the new IDs and history.
  await host.stop();
  if (native) {
    const proof = await nativeRecovery.recoverInstalledNative({
      binary: native, directory: temp, workspace: host.dir, credentials,
      baseline: nativeBaseline, priorTrees, before: nativeBefore, cookie: oldNativeCookie, checkFiles,
    });
    t.diagnostic("Native post-cutover recovery " + JSON.stringify(proof));
    return;
  }
  const original = storage(host.dir);
  const login = await original.auth("login", credentials);
  const before = original.read(original.session(login.key));
  original.close();
  const cli = (dir, ...args) =>
    JSON.parse(
      execFileSync(process.execPath, args, {
        env: { VERITAS_DATA: dir },
        encoding: "utf8",
      }),
    );
  const file = join(root, "after-import.json");
  const dest = join(root, "recovered-7");
  const backup = cli(host.dir, "workspace.js", "backup", file);
  const verified = cli(host.dir, "workspace.js", "verify", file);
  assert.equal(verified.sha256, backup.sha256);
  assert.equal(verified.counts.tasks, scoped.tasks);
  assert.equal(verified.revision, before.revision);
  const report = cli(host.dir, "workspace.js", "restore", file, dest);
  assert.equal(report.locked, 1);
  const recovered = storage(dest);
  t.after(() => recovered.close());
  assert.equal(recovered.session(login.key), undefined);
  await assert.rejects(recovered.auth("login", credentials), { status: 403 });
  const { keyFile } = cli(dest, "server.js", "reset", report.owner);
  const code = readPrivateFixture(keyFile).trim();
  rmSync(keyFile);
  const fresh = await recovered.auth("recover", {
    ...credentials,
    code,
    password: "replacement test phrase 52",
  });
  const after = recovered.read(recovered.session(fresh.key));
  checkFiles(after.shared.tasks);
  assert.deepEqual(after.shared, before.shared);
  assert.deepEqual(after.prefs, before.prefs);
});
