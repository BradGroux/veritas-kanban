import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { start, launch, credentials } from "./support.js";
import { storage, backupWorkspace, verifyWorkspaceBackup } from "../store.js";

test(
  "Two populated local installations with matching usernames, projects and task IDs",
  { timeout: 45000 },
  async (t) => {
    // Both servers use one local echo service. Run state belongs to each installation.
    const tokens = new Map(["Juniper", "Orchid"].map(name => [name, crypto.randomUUID()]));
    const received = [];
    const harness = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const content = JSON.parse(raw).messages.at(-1).content;
      received.push([content, req.headers.authorization === "Bearer " + tokens.get(content)]);
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "Reply " + content } }],
        }),
      );
    }).listen(0, "127.0.0.1");
    await once(harness, "listening");
    t.after(() => harness.close());
    const browser = await launch();
    t.after(() => browser.close());
    async function fixture(label) {
      const server = await start({
        VERITAS_HARNESS_TOKEN: tokens.get(label),
        VERITAS_HARNESS_URL:
          "http://127.0.0.1:" + harness.address().port + "/v1/chat/completions",
      });
      t.after(() => server.close());
      const db = storage(server.dir);
      t.after(() => db.close());
      const owner = await db.auth("setup", credentials);
      const u = () => db.session(owner.key);
      const { code } = db.admin(u(), "invite", { label: "Reader" });
      const admin = await db.auth("join", {
        ...credentials,
        username: "reader",
        name: "Reader",
        code,
      });
      db.admin(u(), "role", { id: admin.actor, role: "admin" });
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
      const save = () => {
        const s = db.read(u());
        db.write(u(), {
          ...s,
          name: u().name,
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
      save();
      task.title = "Final " + label;
      save();
      const headers = (actor) => ({
        origin: server.url,
        cookie: "vk7=" + actor.key,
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
      const turn = {
        requestId: crypto.randomUUID(),
        threadId: crypto.randomUUID(),
        mode: "start",
        engine: "My harness",
        messages: [{ role: "user", content: label }],
      };
      return { server, db, owner, admin, label, file, api, turn, ws, frames };
    }
    const a = await fixture("Juniper"),
      b = await fixture("Orchid");
    assert.notEqual(a.db.workspace, b.db.workspace);
    for (const [local, other] of [
      [a, b],
      [b, a],
    ]) {
      const { api, db, server, admin, owner, label, file, turn, ws } = local;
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
          { headers: { origin: server.url, cookie: "vk7=" + actor.key } },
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
      await api("agent/launch", turn);
      let result;
      for (let i = 0; i < 100; i++) {
        result = await api("agent/status", turn);
        if (result.status === "completed") break;
        await wait(50);
      }
      assert.equal(result.reply, "Reply " + label);
      assert.deepEqual(received.splice(0), [[label, true]]);
      clean(result);
      clean(await api("state"));
      await other.api("agent/status", turn, other.owner, 404);
      const page = await browser.newPage();
      await page
        .context()
        .addCookies([{ name: "vk7", value: admin.key, url: server.url }]);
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
      backupWorkspace(server.dir, path);
      verifyWorkspaceBackup(path);
      const snapshot = clean(JSON.parse(readFileSync(path)));
      assert.ok(snapshot.includes(label) && snapshot.includes(file));
      assert.equal(other.ws.readyState, WebSocket.OPEN);
      assert.equal(other.frames.length, before);
    }
  },
);
