import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { attachLive } from "../live.js";
import { credentials, launch, signup, start, synced } from "./support.js";

test(
  "Only current members receive presence and expired heartbeats leave no editing state",
  { timeout: 12000 },
  async (t) => {
    const server = createServer();
    let clock = 1000;
    const users = {
      one: { slot: 0, id: "one", role: "owner" },
      two: { slot: 1, id: "two", role: "viewer" },
    };
    const store = {
      workspace: "here",
      session: (key) => users[key],
      revision: () => 1,
      discussion: { revision: () => 0 },
      visibleTaskIds: () => new Set([4]),
    };
    const tick = attachLive(
      server,
      store,
      (req) => ({ key: req.headers.cookie }),
      () => clock,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    async function connect(key) {
      const socket = new WebSocket(
        `ws://127.0.0.1:${server.address().port}/live/here`,
        { headers: { cookie: key } },
      );
      t.after(() => socket.terminate());
      await once(socket, "message");
      return socket;
    }
    const owner = await connect("one"),
      viewer = await connect("two");
    const send = (ws, editing) =>
      ws.send(JSON.stringify({ away: false, editing }));
    send(owner, 4);
    send(viewer, 4);
    const [msg] = await once(viewer, "message");
    assert.deepEqual(JSON.parse(msg).presence, [
      { slot: 0, away: false, editing: [4] },
      { slot: 1, away: false, editing: [] },
    ]);
    const closed = once(viewer, "close");
    delete users.two;
    const received = [];
    viewer.on("message", (d) => received.push(d));
    tick();
    assert.equal((await closed)[0], 4401);
    assert.equal(received.length, 0);
    const expired = once(owner, "close");
    clock += 34999;
    tick();
    assert.equal(owner.readyState, WebSocket.OPEN);
    clock++;
    tick();
    assert.equal((await expired)[0], 4000);
    for (const frame of ["refresh", JSON.stringify({ away: false, editing: 4 })]) {
      for (const change of ["session", "identity", "role", "workspace"]) {
        users.two = { slot: 1, id: "two", role: "member" };
        const client = await connect("two");
        const disconnected = once(client, "close");
        const frames = [];
        client.on("message", data => frames.push(data));
        if (change === "session") delete users.two;
        if (change === "identity") users.two.id = "replacement";
        if (change === "role") users.two.role = "viewer";
        if (change === "workspace") store.workspace = "other";
        client.send(frame);
        assert.equal((await disconnected)[0], change === "role" ? 4403 : 4401);
        assert.deepEqual(frames, []);
        store.workspace = "here";
      }
    }
  },
);

test(
  "Editing across devices, away, reconnect, archived work and personal switching",
  { timeout: 55000 },
  async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const a = await browser.newPage({ viewport: { width: 1440, height: 920 } }),
      b = await browser.newPage();
    const errors = [];
    t.after(() => assert.deepEqual(errors, []));
    for (const page of [a, b])
      page.on("pageerror", (e) => errors.push(e.message));
    const frames = [];
    a.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const message = JSON.parse(payload);
        if (message.presence) frames.push(message.presence);
      }),
    );
    await signup(a, server.url);
    a.setDefaultTimeout(10000);
    b.setDefaultTimeout(10000);
    await a.evaluate(() => {
      db.tasks.push({
        id: 1,
        title: "Prepare release",
        p: 0,
        s: 0,
        type: 0,
        owner: 0,
        reviewer: -1,
        minutes: 0,
        checks: [],
        events: [],
        bin: "",
        date: "",
        desc: "",
        output: "",
      });
      save();
    });
    await synced(a);
    const { code } = await a.evaluate(() => api("invite", { label: "Eli" }));
    await b.goto(server.url);
    await b.click("[data-mode=join]");
    for (const [key, value] of Object.entries({
      username: "eli",
      name: "Eli Park",
      password: credentials.password,
      confirm: credentials.password,
      code,
    }))
      await b.fill("[name=" + key + "]", value);
    await b.click(".gate .primary");
    await b.click("text=I saved my key");
    await b.waitForSelector("header");
    await synced(b);
    await a.waitForFunction(() => db.accounts.length === 2);
    await a.evaluate(() => go("settings", 2));
    const status = async (state) => {
      const label = a.locator(`small[data-presence="1"][data-state="${state}"]`);
      await label.waitFor();
      assert.match(await label.ariaSnapshot(), new RegExp(state));
    };
    await status("Online");
    const other = await browser.newPage();
    other.setDefaultTimeout(8000);
    await other.goto(server.url);
    await other.fill("[name=username]", "eli");
    await other.fill("[name=password]", credentials.password);
    await other.click(".gate .primary");
    await other.waitForSelector("header");
    await other.evaluate(() => openTask(1));
    await other.focus("[data-a=edit]");
    await other.keyboard.press("Enter");
    await other.fill(
      '[data-form="edit:title"] [name=title]',
      "Never share this draft",
    );
    await status("Editing");
    await a.evaluate(() => go("project"));
    await a.getByRole("img", { name: "Eli Park · Editing" }).waitFor();
    await a.evaluate(() => openTask(1));
    await a.getByText("Eli Park is editing this task").waitFor();
    if (process.env.PRESENCE_DIR) {
      await mkdir(process.env.PRESENCE_DIR, { recursive: true });
      await a.screenshot({
        path: join(process.env.PRESENCE_DIR, "editing.png"),
      });
    }
    await a.click("[data-a=edit]");
    await a.getByText("Eli Park is editing this task").waitFor();
    await a.click("#actions [data-a=closeActions]");
    await a.evaluate(() => {
      go("settings", 2);
      action("theme");
    });
    await synced(a);
    await a.setViewportSize({ width: 320, height: 900 });
    await status("Editing");
    assert.equal(
      await a.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    if (process.env.PRESENCE_DIR)
      await a.screenshot({
        path: join(process.env.PRESENCE_DIR, "people-phone.png"),
      });
    const actor = await b.evaluate(() => db.accounts[me].id);
    await a.evaluate(id => api("role", { id, role: "viewer" }), actor);
    for (const device of [b, other])
      await device.waitForFunction(() => document.querySelector("header") && cannotEditBoard() && live?.readyState === 1);
    await status("Online");
    const denied = async () => b.evaluate(async () => {
      const state = await api("state");
      const data = workspace(state);
      data.tasks[0].title = "Viewer edit";
      try {
        await api("save", {
          revision: state.revision, version: state.version,
          mutation: crypto.randomUUID(), name: data.people[me], data,
        });
        return 200;
      } catch (e) { return e.status; }
    });
    assert.equal(await denied(), 403);
    await other.close();
    assert.equal(await denied(), 403);
    assert.equal(await b.evaluate(async () => (await api("state")).shared.tasks[0].title), "Prepare release");
    await a.evaluate(id => api("role", { id, role: "member" }), actor);
    await b.waitForFunction(() => !cannotEditBoard() && live?.readyState === 1);
    await status("Online");
    await b.clock.setFixedTime(new Date(Date.now() + 65000));
    await b.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await status("Away");
    await b.keyboard.press("Shift");
    await status("Online");
    await b.context().setOffline(true);
    await b.evaluate(() => live.close());
    await status("Disconnected");
    await b.context().setOffline(false);
    await status("Online");
    await b.evaluate(() => openTask(1));
    await b.click("[data-a=edit]");
    await status("Editing");
    await a.evaluate(() => {
      db.tasks[0].title = "Hidden archive title";
      archiveTask(db.tasks[0]);
      save();
    });
    await synced(a);
    await status("Online");
    await b.evaluate(() =>
      live.send(JSON.stringify({ away: false, editing: 1 })),
    );
    await a.evaluate(
      () =>
        new Promise((resolve) => {
          function received(event) {
            if (!JSON.parse(event.data).presence) return;
            live.removeEventListener("message", received);
            resolve();
          }
          live.addEventListener("message", received);
          live.send(JSON.stringify({ away: false, editing: null }));
        }),
    );
    await a.waitForFunction(
      () => !document.querySelector('[data-state="Editing"]'),
    );
    assert.ok(frames.length);
    assert.doesNotMatch(
      JSON.stringify(frames),
      /Never share|Hidden archive|Prepare release|Eli Park/,
    );
    assert.deepEqual(frames.at(-1).find((x) => x.slot === 1).editing, []);
    await b.click("#actions [data-a=closeActions]");
    await b.evaluate(() => switchWorkspace());
    await b.click('dialog a[href="/?personal"]');
    await b.waitForFunction(
      () => session?.personal && document.querySelector("header"),
    );
    await status("Disconnected");
    assert.equal(await b.locator("[data-state]").count(), 0);

    await a.evaluate(id => api("role", { id, role: "viewer" }), actor);
    const viewer = await browser.newPage();
    viewer.setDefaultTimeout(8000);
    const snapshots = [];
    viewer.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
      const { presence } = JSON.parse(payload);
      if (presence) snapshots.push(presence);
    }));
    await viewer.goto(server.url);
    await viewer.fill("[name=username]", "eli");
    await viewer.fill("[name=password]", credentials.password);
    await viewer.click(".gate .primary");
    await viewer.waitForFunction(() => document.querySelector("header") && cannotEditBoard() && live?.readyState === 1);
    await status("Online");
    const closed = viewer.waitForSelector(".gate [name=password]");
    await a.evaluate(id => api("remove", { id }), actor);
    await closed;
    assert.ok(snapshots.length);
    assert.doesNotMatch(JSON.stringify(snapshots), /Hidden archive|Prepare release|Never share/);
    assert.ok(snapshots.every(group => group.every(person => !person.editing.includes(1))));
  },
);
