import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { launch, signup, start } from "./support.js";

for (const deadline of ["idle", "expires"]) {
  test("Quiet live browser returns to sign-in once after " + deadline, async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    let liveSocket;
    page.on("websocket", ws => { liveSocket = ws; });
    await signup(page, server.url);
    await page.waitForFunction(() => live?.readyState === 1);
    const connections = [];
    page.on("websocket", (socket) => connections.push(socket.url()));
    await page.evaluate(() => new Promise(resolve => {
      live.addEventListener("message", event => {
        if (JSON.parse(event.data).presence) resolve();
      });
      live.send(JSON.stringify({ away: true, editing: null }));
    }));
    assert.ok(liveSocket && !liveSocket.isClosed());
    let frames = 0;
    const sql = new DatabaseSync(join(server.dir, "veritas.sqlite"));
    try {
      // Move only this disposable session's deadline past the live server clock.
      assert.equal(sql.prepare("UPDATE sessions SET " + deadline + "=0").run().changes, 1);
    } finally {
      sql.close();
    }
    liveSocket.on("framereceived", () => frames++);
    await page.waitForSelector(".gate [name=username]", { timeout: 8000 });
    await pause(2500);
    assert.equal(await page.innerText(".gate [role=alert]"), "Your session ended. Sign in again.");
    assert.equal(connections.length, 0);
    assert.equal(frames, 0);
    assert.ok(liveSocket.isClosed());
    assert.equal(await page.locator(".gate [name=password]").isVisible(), true);
    assert.equal(await page.locator("header").count(), 0);
  });
}
