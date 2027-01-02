import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { WebSocket } from "ws";
import { start, launch, credentials, boardAccounts } from "./support.js";
import { backupWorkspace, verifyWorkspaceBackup } from "../store.js";

test(
  "Two populated local installations with matching usernames, projects and task IDs",
  { timeout: 45000 },
  async (t) => {
    // Both servers use one local echo service. Run state belongs to each installation.
    const native = process.env.VERITAS_TEST_NATIVE;
    const cli = process.env.VERITAS_TEST_CLI || native;
    const tokens = new Map(["Juniper", "Orchid"].flatMap(label =>
      ["harness", "model"].map(route => [label + "/" + route, crypto.randomUUID()])
    ));
    const received = [];
    const redirects = [];
    const harness = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      if (req.url === "/redirect-target") {
        redirects.push(true);
        res.writeHead(500).end();
        return;
      }
      const content = JSON.parse(raw).messages.at(-1).content;
      const [label, mode] = content.split(" ");
      const route = req.url === "/v1/chat/completions" ? "harness" :
        req.url === "/v1/model/chat/completions" ? "model" : "unexpected";
      received.push([content, route, req.headers.authorization === "Bearer " + tokens.get(label + "/" + route)]);
      if (mode === "redirect") {
        res.writeHead(307, { location: "/redirect-target" }).end();
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "Reply " + content } }],
        }),
      );
    }).listen(0, "127.0.0.1");
    await once(harness, "listening");
    t.after(() => {
      harness.closeAllConnections();
      harness.close();
    });
    const browser = await launch();
    t.after(() => browser.close());
    async function fixture(label) {
      const base = "http://127.0.0.1:" + harness.address().port;
      const config = {
        VERITAS_NATIVE_LOOPBACK_CHAT: "1",
        VERITAS_HARNESS_TOKEN: tokens.get(label + "/harness"),
        VERITAS_HARNESS_URL: base + "/v1/chat/completions",
        VERITAS_MODEL_TOKEN: tokens.get(label + "/model"),
        VERITAS_MODEL_URL: base + "/v1/model/chat/completions",
      };
      const server = await start(config);
      t.after(() => server.close());
      const db = await boardAccounts(t, server);
      const owner = await db.auth("setup", credentials);
      const { code } = await db.admin(owner, "invite", { label: "Reader" });
      const admin = await db.auth("join", {
        ...credentials,
        username: "reader",
        name: "Reader",
        code,
      });
      await db.admin(owner, "role", { id: admin.actor, role: "admin" });
      const file = Buffer.from("Attachment " + label).toString("base64");
      const task = {
        id: 1,
        p: 0,
        s: 0,
        title: "Notice " + label,
        owner: 1,
        reviewer: 0,
        minutes: 0,
        type: 0,
        bin: "",
        date: "",
        checks: [],
        events: [],
        sources: [{ name: "proof.txt", bytes: file }],
      };
      const save = async () => {
        const s = await db.read(owner);
        await db.write(owner, {
          ...s,
          name: credentials.name,
          data: {
            ...s.prefs,
            projects: ["Release"],
            types: ["Work"],
            tasks: [task],
            templates: [],
            messages: [],
          },
        });
      };
      await save();
      task.title = "Final " + label;
      await save();
      const headers = (actor) => ({
        origin: server.url,
        cookie: actor.cookieName + "=" + actor.key,
        "x-veritas-user": actor.actor,
        "content-type": "application/json",
      });
      async function api(
        path,
        body,
        actor = owner,
        expected = 200,
        workspace = db.workspace,
      ) {
        const r = await fetch(server.url + "/api/" + path, {
          headers: { ...headers(actor), "x-veritas-workspace": workspace },
          method: body ? "POST" : "GET",
          body: body ? JSON.stringify(body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        assert.equal(r.status, expected, path);
        return r.json();
      }
      const ws = new WebSocket(
        server.url.replace("http:", "ws:") + "/live/" + db.workspace,
        { headers: headers(admin) },
      );
      t.after(() => ws.terminate());
      await once(ws, "message");
      const frames = [];
      ws.on("message", (d) => frames.push(JSON.parse(d)));
      const turn = (engine, message = label) => ({
        requestId: crypto.randomUUID(),
        threadId: crypto.randomUUID(),
        mode: "start",
        engine,
        messages: [{ role: "user", content: message }],
      });
      async function reviewed(ticket) {
        const preview = await api("agent/controls", { action: "preview", engine: ticket.engine });
        if (native) assert.ok(preview.providerRevision, "Use the current native provider preview");
        const encoded = JSON.stringify(preview);
        for (const secret of tokens.values()) assert.ok(!encoded.includes(secret));
        return {
          ...ticket,
          previewRevision: preview.revision,
          ...(preview.providerRevision ? { providerRevision: preview.providerRevision } : {}),
        };
      }
      async function terminal(ticket) {
        for (let i = 0; i < 100; i++) {
          const result = await api("agent/status", ticket);
          if (!["queued", "running"].includes(result.status)) return result;
          await wait(40);
        }
        assert.fail("Local fictional turn did not settle");
      }
      return { server, db, owner, admin, label, file, api, turn, reviewed, terminal, ws, frames, config };
    }
    const a = await fixture("Juniper"),
      b = await fixture("Orchid");
    assert.notEqual(a.db.workspace, b.db.workspace);
    for (const [local, other] of [
      [a, b],
      [b, a],
    ]) {
      const { api, db, server, admin, owner, label, file, turn, reviewed, terminal, ws } = local;
      const clean = (value) => {
        const text = JSON.stringify(value);
        for (const secret of tokens.values()) assert.ok(!text.includes(secret));
        assert.ok(
          !text.includes(other.label) &&
            !text.includes(other.file) &&
            !text.includes(other.owner.actor) &&
            !text.includes(other.admin.actor),
        );
        return text;
      };
      for (const actor of [other.owner, other.admin]) {
        assert.equal((await api("state", null, actor)).login, true);
        await api("history", { task: 1 }, actor, 401);
      }
      for (const actor of [owner, admin]) {
        await api("state", null, actor, 404, other.db.workspace);
        await api("save", { workspace: other.db.workspace }, actor, 404);
        const socket = new WebSocket(
          server.url.replace("http:", "ws:") + "/live/" + other.db.workspace,
          { headers: { origin: server.url, cookie: actor.cookieName + "=" + actor.key } },
        );
        const [request, response] = await once(socket, "unexpected-response");
        response.resume();
        request.destroy();
        assert.equal(response.statusCode, 403);
        const state = await api("state", null, actor);
        assert.ok(clean(state).includes(label));
        assert.equal(state.shared.tasks[0].sources[0].bytes, file);
        assert.ok(
          clean(await api("history", { task: 1 }, actor)).includes(
            "Notice " + label,
          ),
        );
      }
      const inbox = await api("state", null, admin);
      assert.ok(
        inbox.prefs.notices.some(
          (n) => n.task === 1 && n.actor === owner.actor,
        ),
      );
      assert.equal(other.ws.readyState, WebSocket.OPEN);
      const before = other.frames.length;
      const delivered = once(ws, "message");
      await api("room", {
        workspace: db.workspace,
        action: "send",
        project: 0,
        task: 1,
        body: "Chat " + label,
        request: crypto.randomUUID(),
      });
      assert.equal(JSON.parse((await delivered)[0]).chat, 1);
      assert.ok(
        clean(
          await api(
            "room",
            { workspace: db.workspace, project: 0, action: "list" },
            admin,
          ),
        ).includes("Chat " + label),
      );
      const sameOwnerBrowser = await db.auth("login", credentials);
      for (const [engine, route] of [["My harness", "harness"], ["Veritas", "model"]]) {
        // Keep the original five-field harness ticket covered in both hosts.
        const ticket = engine === "My harness" ? turn(engine) : await reviewed(turn(engine));
        await api("agent/launch", ticket);
        const result = await terminal(ticket);
        assert.equal(result.status, "completed");
        assert.equal(result.reply, "Reply " + label);
        assert.deepEqual(received.splice(0), [[label, route, true]]);
        clean(result);
        await api("agent/status", ticket, sameOwnerBrowser, 404);
        await other.api("agent/status", ticket, other.owner, 404);
      }
      if (native) {
        const review = await reviewed(turn("Veritas"));
        await api("agent/launch", review, sameOwnerBrowser, 409);
        await other.api("agent/launch", review, other.owner, 409);
        assert.deepEqual(received, []);
      }
      const redirected = await reviewed(turn("My harness", label + " redirect"));
      await api("agent/launch", redirected);
      const failed = await terminal(redirected);
      assert.equal(failed.status, "failed");
      assert.equal(failed.reply, undefined);
      assert.deepEqual(received.splice(0), [[label + " redirect", "harness", true]]);
      assert.deepEqual(redirects, []);
      clean(await api("state"));
      const page = await browser.newPage();
      await page
        .context()
        .addCookies([{ name: admin.cookieName, value: admin.key, url: server.url }]);
      await page.goto(server.url);
      await page.waitForSelector("header");
      await page.keyboard.press("Control+k");
      const input = page.locator("[name=query]"),
        hit = page.locator('#hits [data-a="open:1"]');
      await input.fill(label);
      await hit.waitFor();
      assert.equal(await hit.count(), 1);
      await input.fill(other.label);
      await hit.waitFor({ state: "detached" });
      assert.equal(await hit.count(), 0);
      await page.close();
      const path = join(server.dir, "proof.json");
      let snapshot;
      if (native) {
        const inspect = (...args) => JSON.parse(execFileSync(cli, args, {
          env: { PATH: "", HOME: server.dir, VERITAS_DATA: server.dir },
          encoding: "utf8", timeout: 10000,
        }));
        const archive = inspect("backup", path);
        assert.deepEqual(inspect("verify", path), archive);
        assert.equal(archive.workspace, db.workspace);
        assert.equal(archive.counts.accounts, 2);
        snapshot = clean(readFileSync(path, "utf8"));
      } else {
        backupWorkspace(server.dir, path);
        verifyWorkspaceBackup(path);
        snapshot = clean(JSON.parse(readFileSync(path)));
      }
      assert.ok(snapshot.includes(label) && snapshot.includes(file));
      assert.equal(other.ws.readyState, WebSocket.OPEN);
      assert.equal(other.frames.length, before);
    }
    if (native) {
      const { api, config, owner, reviewed, server, terminal, turn } = a;
      const controls = (input) => api("agent/controls", input);
      const setApproval = async (approve) => {
        const { revision } = await controls({ action: "read" });
        return controls({ action: "configure", revision, approve, limit: 0, hard: false, profiles: {} });
      };
      const prior = await setApproval(true);
      const ticket = await reviewed(turn("My harness", "Juniper waiting"));
      const stale = await reviewed(turn("My harness", "Juniper stale"));
      const parked = await api("agent/launch", ticket, owner, 201);
      assert.equal(parked.status, "queued");
      assert.equal((await controls({ action: "read" })).waiting[0].attempt, parked.attemptId);
      assert.deepEqual(received, []);
      config.VERITAS_HARNESS_TOKEN = crypto.randomUUID();
      tokens.set("Juniper/harness", config.VERITAS_HARNESS_TOKEN);
      await server.restart();
      const cancelled = await terminal({ ...ticket, queueId: parked.queueId, attemptId: parked.attemptId });
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.attemptId, parked.attemptId);
      assert.equal(cancelled.queueId, parked.queueId);
      assert.deepEqual(await api("agent/launch", ticket, owner, 200), cancelled);
      await api("agent/launch", stale, owner, 409);
      const current = await controls({ action: "read" });
      assert.equal(current.used, prior.used);
      assert.deepEqual(current.waiting, []);
      assert.deepEqual(received, []);
      await setApproval(false);
      const fresh = await reviewed(turn("My harness"));
      assert.notEqual(fresh.providerRevision, stale.providerRevision);
      await api("agent/launch", fresh);
      const result = await terminal(fresh);
      assert.equal(result.status, "completed");
      assert.equal(result.reply, "Reply Juniper");
      assert.deepEqual(received.splice(0), [["Juniper", "harness", true]]);
      config.VERITAS_NATIVE_LOOPBACK_CHAT = "0";
      await server.restart();
      for (const engine of ["My harness", "Veritas"]) {
        await api("agent/controls", { action: "preview", engine }, owner, 403);
      }
      assert.deepEqual(received, []);
    }
  },
);
