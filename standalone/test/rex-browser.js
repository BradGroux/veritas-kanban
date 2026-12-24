import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, existsSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { start, launch, signup, synced } from "./support.js";
for (const width of [320, 1440])
  test("Local Rex status from task Run at " + width, async (t) => {
    const binary = process.env.TEST_REX;
    assert.ok(binary);
    const root = realpathSync(mkdtempSync("/tmp/vk-rex-ui-"));
    const socket = join(root, "rex.sock"),
      address = "unix://" + socket;
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      SHELL: "/bin/sh",
    };
    const config = join(root, "init.lua");
    const worktree = join(root, "review");
    const script = realpathSync(
      fileURLToPath(new URL("../rex-viewer.js", import.meta.url)),
    );
    writeFileSync(
      config,
      `rex.set("resume.trust.veritas", {
      command = { ${JSON.stringify(process.execPath)}, ${JSON.stringify(script)}, "--monitor", rex.match.uuid },
      dir = ${JSON.stringify(worktree)},
    })`,
    );
    const launchRex = () =>
      spawn(
        binary,
        [
          "server",
          "run",
          "--listen",
          address,
          "--state-dir",
          join(root, "state"),
          "--config",
          config,
          "--restore=true",
          "--no-fs",
        ],
        { env, stdio: "ignore" },
      );
    let child = launchRex(),
      stopped = once(child, "close");
    t.after(async () => {
      child.kill();
      await stopped;
      rmSync(root, { force: true, recursive: true });
    });
    async function wait(fn) {
      for (let i = 0; i < 80; i++) {
        if (fn()) return;
        await delay(100);
      }
      throw Error("Missing Rex state");
    }
    await wait(() => existsSync(socket));
    const run = (...args) =>
      execFileSync(binary, ["-S", address, "--autostart=false", ...args], {
        env,
        timeout: 4000,
        stdio: "pipe",
        encoding: "utf8",
      });
    const session = JSON.parse(
      run("new", "QA", "--shell=none", "--json", "--", "/bin/sleep", "80"),
    ).session_id;

    const git = (...args) =>
      execFileSync("/usr/bin/git", args, {
        env,
        cwd: root,
        encoding: "utf8",
        stdio: "pipe",
      }).trim();
    git("init", "-q", "repo");
    git(
      "-C",
      "repo",
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "Base",
    );
    const revision = git("-C", "repo", "rev-parse", "HEAD");
    git("-C", "repo", "worktree", "add", "--detach", worktree, revision);
    const calls = [];
    const provider = createServer((req, res) => {
      req.resume();
      calls.push(res);
    }).listen(0, "127.0.0.1");
    await once(provider, "listening");
    t.after(() => {
      provider.closeAllConnections();
      provider.close();
    });
    const server = await start({
      VERITAS_REX_VIEWER: JSON.stringify({
        binary,
        socket,
        worktree,
        revision,
      }),
      VERITAS_HARNESS_URL: "http://127.0.0.1:" + provider.address().port,
    });
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width, height: 840 } });
    const page = await context.newPage();
    await signup(page, server.url);
    if (width === 320) await page.evaluate(() => action("theme"));
    const press = async (sel) => {
      await page.locator(sel).first().press("Enter");
      await synced(page);
    };
    const act = (name) => press('[data-a^="' + name + '"]:visible');
    const inspect = () =>
      JSON.parse(run("session", "inspect", session, "--json")).windows;
    const attempts = [];
    function viewerPids(id) {
      try {
        return execFileSync(
          "/usr/bin/pgrep",
          ["-f", "rex-viewer[.]js --monitor " + id + "$"],
          { encoding: "utf8", stdio: "pipe" },
        )
          .trim()
          .split("\n");
      } catch (e) {
        if (e.status === 1) return [];
        throw e;
      }
    }
    async function follow(index) {
      await page.evaluate(() => go("mine"));
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Plan offline task creation");
      await press(".screen .primary");
      await act("taskSections");
      await act("section:Run");
      await act("askTask");
      await page.selectOption(".agent-choice", "My harness");
      await page.fill(".chat-panel textarea", "Private request");
      await page.press(".chat-panel textarea", "Enter");
      if (index === 1) await wait(() => calls.length === 1);
      else
        await page
          .locator(".turn-status")
          .filter({ hasText: "Queued" })
          .waitFor();
      await page.waitForFunction(
        () => pendingTurns.get(selectedChat().id)?.attemptId,
      );
      const id = await page.evaluate(
        () => pendingTurns.get(selectedChat().id).attemptId,
      );
      assert.match(id, /^[a-f0-9-]{36}$/);
      attempts.push(id);
      await act("chatClose");
      await press("vk-attempts summary");
      await press("[data-monitor]");
      await page.getByText("Enter a Rex session ID.").waitFor();
      await page.fill(
        "[data-rex-session]",
        "session:00000000-0000-0000-0000-000000000000",
      );
      await press("[data-monitor]");
      await page.getByText(/Viewer unavailable/).waitFor();
      await page.fill("[data-rex-session]", session);
      await press("[data-monitor]");
      const status = page.locator("[data-monitor-result]");
      await page.waitForFunction(
        () =>
          document.querySelector("[data-monitor-result]")?.innerText !==
          "Opening viewer…",
      );
      assert.equal(await status.innerText(), "Viewer opened in Rex.");
      const windows = inspect();
      assert.equal(windows.length, index + 1);
      const block = windows[index].focused_block_id;
      const capture = () => run("block", "capture", "-b", block, "--trim");
      await wait(() => capture().includes("/#task/VK-" + index));
      const ref = await page.inputValue("[data-run]");
      const again = await page.evaluate(
        async (data) => {
          try {
            await api("agent/monitor", data);
            return true;
          } catch {
            return false;
          }
        },
        { ref, task: index, session },
      );
      assert.equal(again, false);
      assert.equal(inspect().length, index + 1);
      return capture;
    }
    const capture = await follow(1);
    await wait(() => capture().includes("Working"));
    await page.evaluate(() =>
      api("agent/controls", {
        action: "configure",
        revision: 0,
        approve: true,
        limit: 0,
        hard: false,
        profiles: {},
      }),
    );
    const second = await follow(2);
    await wait(() => second().includes("Permission needed"));
    assert.equal(calls.length, 1);
    const blocks = inspect().map((w) => w.focused_block_id);
    const original = attempts.map(viewerPids);
    assert.deepEqual(
      original.map((p) => p.length),
      [1, 1],
    );
    child.kill();
    await stopped;
    await delay(1850);
    child = launchRex();
    stopped = once(child, "close");
    await wait(() => existsSync(socket));
    await wait(() => inspect().length === 3);
    assert.deepEqual(
      inspect().map((w) => w.focused_block_id),
      blocks,
    );
    assert.equal(calls.length, 1);
    await page.evaluate(async () => {
      const { waiting } = await api("agent/controls", { action: "read" });
      await api("agent/controls", {
        action: "approve",
        attempt: waiting[0].attempt,
      });
    });
    await wait(() => second().includes("Blocked"));
    const restored = attempts.map(viewerPids);
    assert.deepEqual(
      restored.map((p) => p.length),
      [1, 1],
    );
    for (let i = 0; i < 2; i++) assert.notEqual(restored[i][0], original[i][0]);
    calls[0].end(
      JSON.stringify({ choices: [{ message: { content: "Private answer" } }] }),
    );
    await wait(() => capture().includes("Finished"));
    assert.doesNotMatch(capture(), /Private|Plan offline/);
    await wait(() => calls.length === 2 && second().includes("Working"));
    calls[1].writeHead(500);
    calls[1].end("Private error");
    await wait(() => second().includes("Run failed"));
    assert.doesNotMatch(second(), /Private|VK-1|Finished/);
    assert.doesNotMatch(capture(), /VK-2|Run failed|Permission needed|Blocked/);
    assert.equal(inspect().length, 3);
    for (const [i, screen] of [capture, second].entries()) {
      const link = server.url + "/#task/VK-" + (i + 1);
      assert.ok(screen().includes(link));
      const tab = await page.context().newPage();
      await tab.goto(link);
      assert.equal(
        await tab.innerText(".detail h1"),
        "Plan offline task creation",
      );
      assert.equal(await tab.evaluate(() => task().id), i + 1);
      await tab.close();
    }
    if (width === 320) {
      await page.close();
      assert.equal(inspect().length, 3);
      await server.stop();
    } else await page.evaluate(() => api("logout", {}));
    await wait(() =>
      attempts.every(
        (id) =>
          !viewerPids(id).length && !existsSync("/tmp/vk7-" + id + ".sock"),
      ),
    );
    assert.equal(calls.length, 2);

    assert.equal(git("-C", worktree, "status", "--porcelain"), "");
  });
