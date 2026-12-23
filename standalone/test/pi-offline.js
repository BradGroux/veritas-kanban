import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { piProbeFlags } from "../pi.js";
import { piTurn } from "../pi-turn.js";

// Opt-in local qualification only, with a disposable profile and only the loopback fixture.
assert.ok(
  process.env.TEST_PI,
  "Set TEST_PI to the trusted Pi 1.10.0 CLI entry",
);
const entry = realpathSync(process.env.TEST_PI);
const root = dirname(dirname(dirname(entry)));
assert.equal(
  JSON.parse(readFileSync(join(root, "package.json"))).version,
  "1.10.0",
);
for (const mode of ["success", "failure", "cancel", "tool"])
  test("Pi 1.10.0 offline provider " + mode, async (t) => {
    let calls = 0;
    const server = createServer(async (req, res) => {
      let input = "";
      for await (const chunk of req) input += chunk;
      const body = JSON.parse(input);
      if (
        req.url !== "/v1/chat/completions" ||
        req.method !== "POST" ||
        !JSON.stringify(body.messages).includes("Confirm launch pricing.") ||
        !body.stream ||
        body.model !== "smoke" ||
        body.tools?.length
      )
        return res.writeHead(400).end();
      calls++;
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
      res.write(event({ role: "assistant", content: "Launch " }));
      if (mode === "cancel") return;
      res.write(event({ content: "pricing confirmed." }));
      res.end(
        event({}, "stop", {
          prompt_tokens: 11,
          completion_tokens: 4,
          total_tokens: 15,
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
    const home = realpathSync(mkdtempSync(join(tmpdir(), "vk-runtime-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agent = join(home, "profile"),
      cwd = join(home, "work");
    mkdirSync(cwd);
    // Keep the project discovery walk inside the disposable tree.
    mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
    mkdirSync(agent);
    writeFileSync(
      join(agent, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: "http://127.0.0.1:" + port + "/v1",
            api: "openai-completions",
            apiKey: "fixture-only",
            models: [{ id: "smoke" }],
          },
        },
      }),
    );
    const profile =
      '(version 1)(allow default)(deny network* process-fork file-write*)(allow network-outbound (remote ip "localhost:' +
      port +
      '"))(allow file-write* (subpath ' +
      JSON.stringify(home) +
      "))";
    const proc = spawn(
      "/usr/bin/sandbox-exec",
      [
        "-p",
        profile,
        process.execPath,
        "--permission",
        "--allow-fs-read=" + root,
        "--allow-fs-read=" + home,
        "--allow-fs-write=" + home,
        "--allow-net",
        entry,
        ...piProbeFlags,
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
    const identity = {
      workspace: "test",
      task: "pricing",
      session: "local",
      attempt: randomUUID(),
    };
    const turn = piTurn(proc, identity, "Confirm launch pricing.", {
      timeout: 8000,
      grace: 1200,
      onStatus(kind) {
        if (kind === "streaming" && mode === "cancel")
          turn.attach(identity).cancel();
      },
    });
    const result = await turn.done;
    assert.equal(calls, 1);
    assert.ok(!JSON.stringify(result).includes("private failure"));
    assert.throws(() => turn.attach(identity), /unavailable/);
    if (mode === "tool") {
      assert.equal(result.status, "denied");
      assert.equal(result.reply, "");
      assert.equal(result.events.at(-1), "unexpected tool");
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
    } else assert.ok(result.events.includes("incomplete"));
  });
