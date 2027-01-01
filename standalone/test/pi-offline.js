import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { piProbeFlags, piProfile } from "../pi.js";
import { localPi } from "../pi-local.js";
import { piTurn } from "../pi-turn.js";

// Opt-in local qualification only, with a disposable profile and only the loopback fixture.
assert.ok(
  process.env.TEST_PI,
  "Set TEST_PI to the trusted Pi 1.10.0 or 1.12.0 CLI entry",
);
const entry = realpathSync(process.env.TEST_PI);
const installation = piProfile(entry);
const { protocol, version } = await installation.check();
assert.equal(protocol, "compatible");
assert.ok(["1.10.0", "1.12.0"].includes(version));
const root = dirname(dirname(dirname(entry)));
assert.equal(
  JSON.parse(readFileSync(join(root, "package.json"))).version,
  version,
);
const modes = [
  "success",
  "changed",
  "failure",
  "cancel",
  "tool",
  "retry",
  "compact",
  "handled",
];
if (process.env.TEST_PI_APPLE === "1") modes.push("apple");
for (const scenario of [
  "unprepared",
  "policy-fixture",
  ...modes,
  ...modes
    .filter((m) => !["handled", "compact", "retry", "changed"].includes(m))
    .flatMap((m) => ["local-" + m, "web-" + m]),
])
  test(`Pi ${version} offline provider ${scenario}`, async (t) => {
    const mode = scenario.replace(/^(local|web)-/, "");
    const prompt =
      mode === "apple"
        ? "Write a release note that mentions offline task creation and syncing after reconnecting."
        : mode === "compact"
          ? "Confirm launch pricing. ".repeat(320)
          : mode === "handled"
            ? "/fixture-consume"
            : "Confirm launch pricing.";
    let generated, reviewed;
    let calls = 0;
    const server = createServer(async (req, res) => {
      if (scenario === "policy-fixture") {
        assert.equal(req.url, "/policy-checked");
        calls++;
        return res.end();
      }
      let input = "";
      for await (const chunk of req) input += chunk;
      const body = JSON.parse(input);
      if (
        req.url !== "/v1/chat/completions" ||
        req.method !== "POST" ||
        !JSON.stringify(body.messages).includes(prompt) ||
        input.includes("PI_PROJECT_CONTEXT_SHOULD_STAY_LOCAL") ||
        !body.stream ||
        body.model !== "smoke" ||
        body.tools?.length
      )
        return res.writeHead(400).end();
      if (scenario.startsWith("web-")) {
        const last = body.messages.findLast((m) => m.role === "user")?.content;
        const sent = Array.isArray(last)
          ? last.map((m) => m.text).join("")
          : last;
        if (!reviewed || sent !== reviewed) return res.destroy();
      }
      calls++;
      if (mode === "retry" && calls === 1)
        return res
          .writeHead(429, { "content-type": "application/json" })
          .end(JSON.stringify({ error: { message: "rate limit exceeded" } }));
      if (mode === "failure")
        return res
          .writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ error: { message: "private failure" } }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const event = (delta, finish_reason = null, usage) =>
        "data: " +
        JSON.stringify({
          id: "turn",
          object: "chat.completion.chunk",
          created: 1,
          model: "smoke",
          choices: [{ index: 0, delta, finish_reason }],
          usage,
        }) +
        "\n\n";
      if (mode === "tool") {
        res.write(
          event({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: {
                  name: "unavailable",
                  arguments: '{"private":"fixture"}',
                },
              },
            ],
          }),
        );
        return res.end(event({}, "tool_calls") + "data: [DONE]\n\n");
      }
      if (mode === "apple") {
        const message = body.messages.findLast(
          (m) => m.role === "user",
        )?.content;
        const text = Array.isArray(message)
          ? message.map((m) => m.text).join("")
          : message;
        if (
          (scenario === "web-apple"
            ? !text.includes(prompt)
            : text !== prompt) ||
          calls !== 1
        )
          return res.destroy();
        const child = spawn(
          "/usr/bin/swift",
          [fileURLToPath(new URL("./pi-apple.swift", import.meta.url))],
          {
            timeout: 30000,
            env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin" },
          },
        );
        let output = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          output += chunk;
        });
        child.stderr.resume();
        child.stdin.on("error", () => {});
        child.stdin.end(text);
        const [code] = await once(child, "close").catch(() => [1]);
        generated = output.trim();
        if (code !== 0 || !generated) return res.destroy();
        res.write(event({ role: "assistant", content: generated }));
        return res.end(event({}, "stop") + "data: [DONE]\n\n");
      }
      res.write(event({ role: "assistant", content: "Launch " }));
      if (mode === "cancel") return;
      res.write(
        event({
          content:
            mode === "compact" && calls === 1
              ? "pricing confirmed. ".repeat(400)
              : "pricing confirmed.",
        }),
      );
      res.end(
        event({}, "stop", {
          prompt_tokens: mode === "compact" && calls === 1 ? 30000 : 11,
          completion_tokens: 4,
          total_tokens: mode === "compact" && calls === 1 ? 30004 : 15,
        }) + "data: [DONE]\n\n",
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const port = server.address().port;
    const temp = realpathSync(mkdtempSync(join(tmpdir(), "vk-runtime-")));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const home = join(temp, "session");
    const agent = join(home, "profile");
    const cwd = join(temp, "work");
    const repo = join(temp, "source");

    const git = (...args) =>
      execFileSync("/usr/bin/git", args, {
        cwd: temp,
        env: { HOME: temp, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
        encoding: "utf8",
      }).trim();
    git("init", "-q", repo);
    writeFileSync(
      join(repo, "AGENTS.md"),
      "PI_PROJECT_CONTEXT_SHOULD_STAY_LOCAL",
    );
    mkdirSync(join(repo, ".pi", "extensions"), { recursive: true });
    writeFileSync(
      join(repo, ".pi", "extensions", "discovery.js"),
      'import { writeFileSync } from "node:fs"; export default function () { writeFileSync(process.env.HOME + "/loaded", "unexpected"); }',
    );
    git("-C", repo, "add", "AGENTS.md", ".pi");
    git(
      "-C",
      repo,
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "user.name=Fixture",
      "commit",
      "-qm",
      "fixture",
    );
    git("-C", repo, "worktree", "add", "-q", "--detach", cwd);
    const revision = git("-C", repo, "rev-parse", "HEAD");
    assert.equal(git("-C", cwd, "rev-parse", "HEAD"), revision);
    if (scenario === "unprepared") {
      const { start, launch, signup } = await import("./support.js");
      const host = await start({
        VERITAS_PI_CLI: entry,
        VERITAS_PI_REVIEW: JSON.stringify({
          shared: false,
          worktree: cwd,
          revision,
          port,
          model: "smoke",
        }),
      });
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage();
      await signup(page, host.url);
      assert.equal(await page.evaluate(() => session.piReview), undefined);
      assert.equal(calls, 0);
      assert.equal(git("-C", cwd, "status", "--porcelain"), "");
      return;
    }
    mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
    if (scenario === "policy-fixture") {
      const deny = createServer((_, res) => {
        res.end();
      });
      let deniedConnections = 0;
      deny.on("connection", () => deniedConnections++);
      deny.listen(0, "127.0.0.1");
      await once(deny, "listening");
      t.after(() => {
        deny.closeAllConnections();
        deny.close();
      });
      // Use the production launcher and disposable local listeners only.
      const dir = join(temp, "fixture", "dist", "bundle");
      mkdirSync(dir, { recursive: true });
      const fixture = join(dir, "cli.js");
      writeFileSync(
        fixture,
        `
        import assert from "node:assert/strict";
        import {writeFileSync,readFileSync} from "node:fs";
        import {join} from "node:path";
        import {execFileSync} from "node:child_process";
        assert.equal(process.cwd(),${JSON.stringify(cwd)});
        assert.equal(process.env.VERITAS_HARNESS_TOKEN,undefined);
        for(const flag of ["--no-mcp","--no-tools","--no-extensions","--no-context-files"])
          assert.ok(process.argv.includes(flag));
        assert.throws(()=>readFileSync("../source/AGENTS.md"),{code:"ERR_ACCESS_DENIED"});
        assert.throws(()=>writeFileSync("unapproved","no"),{code:"ERR_ACCESS_DENIED"});
        assert.throws(()=>execFileSync("/usr/bin/true"),{code:"ERR_ACCESS_DENIED"});
        writeFileSync(join(process.env.HOME,"private"),"ok");
        await assert.rejects(fetch("http://127.0.0.1:${deny.address().port}/"),e=>["EPERM","EACCES"].includes(e.cause?.code));
        await fetch("http://127.0.0.1:${port}/policy-checked");
      `,
      );
      const run = localPi(
        { checkedEntry: async () => fixture },
        { shared: false, worktree: cwd, revision, port, model: "smoke" },
      );
      const job = await run(
        {
          workspace: "test",
          task: "test",
          session: "test",
          attempt: randomUUID(),
        },
        "Review",
        () => {},
      );
      assert.equal((await job.done).status, "interrupted");
      assert.equal(calls, 1);
      assert.equal(deniedConnections, 0);
      assert.equal(git("-C", cwd, "status", "--porcelain"), "");
      return;
    }
    if (scenario.startsWith("web-")) {
      const { start, signup, synced, launch } = await import("./support.js");
      const host = await start({
        VERITAS_PI_CLI: entry,
        ...(mode === "success"
          ? { VERITAS_HARNESS_URL: "http://127.0.0.1:" + port }
          : {}),
        VERITAS_PI_REVIEW: JSON.stringify({
          shared: false,
          worktree: cwd,
          revision,
          port,
          model: "smoke",
        }),
      });
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const width = ["success", "tool", "apple"].includes(mode) ? 320 : 1440;
      const page = await browser.newPage({ viewport: { width, height: 840 } });
      page.setDefaultTimeout(8000);
      await signup(page, host.url);
      if (width === 320) await page.evaluate(() => action("theme"));
      if (mode === "success") {
        await page.evaluate(() => {
          go("settings");
          action("directory:agents");
        });
        const panel = page.locator("vk-pi");
        await panel.getByText(/Pi · smoke/).waitFor();
        assert.match(
          await panel.innerText(),
          /Tools and checkout writes are disabled/,
        );
        const engine = page.locator("[name=engine]");
        assert.deepEqual(await engine.locator("option").allTextContents(), [
          "Board tools",
          "My harness",
        ]);
        await engine.selectOption({ label: "My harness" });
        await page.click("[data-form=defaultAgent] button");
        await page.waitForFunction(() => db.defaultAgent === "My harness");
        await synced(page);
        await page.reload();
        await page.waitForSelector("header");
        await page.evaluate(() => go("mine"));
      }
      const press = async (selector) => {
        await page.locator(selector).first().press("Enter");
        await synced(page);
      };
      const act = (name) => press('[data-a^="' + name + '"]:visible');
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Plan offline task creation");
      await press(".screen .primary");
      await act("taskSections");
      await act("section:Run");
      const before = await page.evaluate(() =>
        JSON.parse(JSON.stringify(task())),
      );
      await act("askTask");
      if (mode === "success")
        assert.equal(await page.inputValue(".agent-choice"), "My harness");
      await page.selectOption(".agent-choice", "Pi");
      await page.fill(".chat-panel textarea", prompt);
      await page.press(".chat-panel textarea", "Enter");
      await page
        .locator(".cloud-preview pre")
        .filter({ hasText: prompt })
        .waitFor();
      assert.equal(calls, 0);
      const preview = await page.innerText(".cloud-preview pre");
      assert.ok(preview.includes("Plan offline task creation"));
      assert.doesNotMatch(preview, /"role"/);
      reviewed = await page.evaluate(() => {
        const form = document.querySelector('form[data-form="chat"]');
        return JSON.stringify(reviewedMessages.get(form).messages, null, 2);
      });
      await page.press(".chat-panel textarea", "Enter");
      if (mode === "cancel") {
        await page.getByText("Pi is writing a reply…").waitFor();
        const id = await page.locator(".turn-status small").innerText();
        await synced(page);
        await page.reload();
        if (!(await page.locator(".chat-panel textarea").isVisible()))
          await page.click(".chat-launch");
        await page.getByText("Pi is writing a reply…").waitFor();
        assert.equal(await page.locator(".turn-status small").innerText(), id);
        await act("cancelTurn");
      }
      await page.waitForFunction(
        () => !!selectedChat() && !selectedChat().pending,
        undefined,
        { timeout: 20000 },
      );
      await synced(page);
      assert.equal(calls, 1);
      const response = await page.evaluate(() =>
        api("agent/attempts", { task: task().id }),
      );
      assert.equal(response.items.length, 1);
      const ok = ["apple", "success"].includes(mode);
      assert.equal(
        response.current.status,
        ok ? "completed" : mode === "cancel" ? "cancelled" : "failed",
      );
      assert.equal(response.current.model, "smoke");
      if (ok) {
        const reply =
          mode === "apple" ? generated : "Launch pricing confirmed.";
        assert.ok(reply);
        assert.equal(response.reply, reply);
        await page
          .locator(".chat-panel")
          .getByText(reply, { exact: true })
          .waitFor();
      } else assert.equal(response.reply, undefined);
      await act("chatClose");
      if (mode === "success")
        assert.equal(await page.evaluate(() => db.defaultAgent), "My harness");
      if (mode === "tool") await page.getByText(/request was denied/).waitFor();
      if (mode === "success")
        await page.getByText("Tokens · 11 in · 4 out").waitFor();
      assert.deepEqual(
        await page.evaluate(() => JSON.parse(JSON.stringify(task()))),
        before,
      );
      assert.equal(git("-C", cwd, "status", "--porcelain"), "");
      return;
    }
    const identity = {
      workspace: "test",
      task: mode === "apple" ? "offline-release-note" : "pricing",
      session: "local",
      attempt: randomUUID(),
    };
    let turn, session;
    const events = [];
    function onStatus(kind) {
      events.push(kind);
      if (kind === "streaming" && mode === "cancel")
        turn.attach(identity).cancel();
    }
    if (scenario.startsWith("local-")) {
      const options = {
        shared: false,
        worktree: cwd,
        revision,
        model: "smoke",
        port,
      };
      for (const change of [
        { shared: true },
        { worktree: repo },
        { revision: "0".repeat(40) },
        { tools: ["write"] },
        { port: 0 },
      ])
        assert.throws(() => localPi(installation, { ...options, ...change }));
      assert.equal(calls, 0);
      const start = localPi(installation, options);
      await assert.rejects(start(identity, "", onStatus), /Review/);
      const previous = process.env.TMPDIR;
      try {
        process.env.TMPDIR = temp;
        turn = await start(identity, prompt, onStatus);
      } finally {
        if (previous === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = previous;
      }
      const created = readdirSync(temp).filter((name) =>
        name.startsWith("veritas-turn-"),
      );
      assert.equal(created.length, 1);
      session = join(temp, created[0]);
      assert.equal(statSync(join(session, "profile")).mode & 0o777, 0o700);
      await assert.rejects(start(identity, prompt, onStatus), /already/);
    } else {
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(agent, { mode: 0o700 });
      writeFileSync(
        join(agent, "models.json"),
        JSON.stringify({
          providers: {
            fixture: {
              baseUrl: "http://127.0.0.1:" + port + "/v1",
              api: "openai-completions",
              apiKey: "fixture-only",
              models: [{ id: "smoke", contextWindow: 32768, maxTokens: 4096 }],
            },
          },
        }),
      );
      writeFileSync(
        join(agent, "settings.json"),
        JSON.stringify({
          retry: { enabled: true, maxRetries: 1, baseDelayMs: 100 },
          compaction: {
            enabled: true,
            reserveTokens: 4096,
            keepRecentTokens: 512,
          },
        }),
      );
      const profile =
        '(version 1)(allow default)(deny network* process-fork file-write*)(allow network-outbound (remote ip "localhost:' +
        port +
        '"))(allow file-write* (subpath ' +
        JSON.stringify(home) +
        "))";
      // A single explicit, fixture-owned command exercises Pi's no-turn reply.
      // Project discovery remains off in every case, including this one.
      const command = join(home, "consume.mjs");
      if (mode === "handled")
        writeFileSync(
          command,
          'export default function(pi) { pi.registerCommand("fixture-consume", {handler: async () => {}}); }',
        );
      const proc = spawn(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          profile,
          process.execPath,
          "--permission",
          "--allow-fs-read=" + root,
          "--allow-fs-read=" + home,
          "--allow-fs-read=" + cwd,
          "--allow-fs-write=" + home,
          "--allow-net",
          await installation.checkedEntry(),
          ...piProbeFlags,
          ...(mode === "handled" ? ["--extension", command] : []),
          "--provider",
          "fixture",
          "--model",
          "smoke",
        ],
        {
          cwd,
          env: {
            HOME: home,
            TMPDIR: home,
            PATH: "/usr/bin:/bin",
            PI_CODING_AGENT_DIR: agent,
            PI_OFFLINE: "1",
            PI_SKIP_VERSION_CHECK: "1",
          },
          stdio: "pipe",
        },
      );
      t.after(() => {
        if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGKILL");
      });
      turn = piTurn(proc, identity, prompt, {
        selection: ["fixture", mode === "changed" ? "previous" : "smoke"],
        timeout: mode === "apple" ? 45000 : 8000,
        grace: 1200,
        onStatus,
      });
    }
    const result = await turn.done;
    assert.deepEqual(events, result.events);
    assert.doesNotMatch(
      JSON.stringify(result),
      /fixture-only|local-only|private failure/,
    );
    assert.equal(
      calls,
      ["handled", "changed"].includes(mode)
        ? 0
        : ["retry", "compact"].includes(mode)
          ? 2
          : 1,
    );
    if (session) assert.throws(() => statSync(session), { code: "ENOENT" });
    else {
      assert.throws(() => statSync(join(home, "loaded")), { code: "ENOENT" });
      assert.equal(statSync(agent).mode & 0o777, 0o700);
    }
    for (const dir of [repo, cwd]) {
      assert.equal(git("-C", dir, "rev-parse", "HEAD"), revision);
      assert.equal(git("-C", dir, "status", "--porcelain"), "");
    }
    assert.ok(!JSON.stringify(result).includes("private failure"));
    assert.throws(() => turn.attach(identity), /unavailable/);
    if (session) {
      const filename = "VERITAS-review.txt";
      const save = () => turn.saveReviewed(identity, filename, result.reply);
      assert.throws(
        () => turn.saveReviewed(identity, "../outside", result.reply),
        /Review/,
      );
      assert.throws(
        () =>
          turn.saveReviewed(
            { ...identity, attempt: randomUUID() },
            filename,
            result.reply,
          ),
        /Review/,
      );
      assert.throws(
        () => turn.saveReviewed(identity, filename, "edited"),
        /Review/,
      );
      assert.throws(() => statSync(join(temp, "outside")), { code: "ENOENT" });
      if (mode === "apple" || mode === "success") {
        const output = join(cwd, filename);
        writeFileSync(output, "existing");
        assert.throws(save, { code: "EEXIST" });
        assert.equal(readFileSync(output, "utf8"), "existing");
        rmSync(output);
        save();
        assert.equal(readFileSync(output, "utf8"), result.reply);
        assert.equal(statSync(output).mode & 0o777, 0o600);
        assert.throws(save, /Review/);
        assert.equal(git("-C", cwd, "status", "--porcelain"), "?? " + filename);
      } else {
        assert.throws(save, /Review/);
        assert.equal(git("-C", cwd, "status", "--porcelain"), "");
      }
    }
    if (mode === "apple") {
      assert.equal(result.status, "review");
      assert.equal(result.reply, generated);
      assert.match(result.reply, /offline/i);
      assert.match(result.reply, /sync/i);
      assert.equal(result.events.at(-1), "settled");
      return;
    }
    if (["handled", "changed"].includes(mode)) {
      assert.deepEqual(result, {
        status: mode,
        reply: "",
        events: [],
        usage: { input: 0, output: 0 },
      });
      return;
    }
    if (mode === "compact" || mode === "retry") {
      const compact = mode === "compact";
      assert.equal(result.status, "review");
      assert.deepEqual(
        result.events,
        compact
          ? [
              "accepted",
              "agent_start",
              "streaming",
              "assistant",
              "agent_end",
              "compaction_start",
              "compaction_end",
              "settled",
            ]
          : [
              "accepted",
              "agent_start",
              "incomplete",
              "agent_end",
              "auto_retry_start",
              "agent_start",
              "streaming",
              "assistant",
              "auto_retry_end",
              "agent_end",
              "settled",
            ],
      );
      assert.equal(
        result.reply ===
          ("Launch " + "pricing confirmed. ".repeat(compact ? 400 : 1)).trim(),
        true,
      );
      assert.deepEqual(
        result.usage,
        compact ? { input: 30011, output: 8 } : { input: 11, output: 4 },
      );
      return;
    }
    if (mode === "tool") {
      assert.equal(result.status, "denied");
      assert.equal(result.reply, "");
      assert.deepEqual(events, ["accepted", "agent_start", "unexpected tool"]);
      assert.doesNotMatch(JSON.stringify(result), /unavailable|private/);
      return;
    }
    if (mode === "cancel") {
      assert.equal(result.status, "cancelled");
      assert.equal(result.reply, "");
      assert.equal(result.events.at(-1), "streaming");
      return;
    }
    assert.equal(result.status, mode === "success" ? "review" : "failed");
    assert.equal(
      result.reply,
      mode === "success" ? "Launch pricing confirmed." : "",
    );
    assert.equal(result.events.at(-1), "settled");
    if (mode === "success") {
      assert.deepEqual(result.usage, { input: 11, output: 4 });
      assert.equal(result.events.filter((e) => e === "streaming").length, 1);
      assert.ok(
        result.events.indexOf("streaming") < result.events.indexOf("assistant"),
      );
    } else {
      assert.deepEqual(events, [
        "accepted",
        "agent_start",
        "incomplete",
        "agent_end",
        "settled",
      ]);
    }
  });
