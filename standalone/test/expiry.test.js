import { browserFor } from "./browser-fixture.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { signup, start } from "./support.js";

for (const deadline of ["idle", "expires"]) {
  test("Quiet live browser returns to sign-in once after " + deadline, async (t) => {
    const server = await start();
    t.after(() => server.close());
    const browser = await browserFor(t);
    // Setup saves the first preferences and can schedule an HTTP refresh.
    // Start the quiet session in a new document with the same login cookie.
    const context = await browser.newContext();
    const setup = await context.newPage();
    await signup(setup, server.url);
    await setup.close();
    const page = await context.newPage();
    let liveSocket;
    page.on("websocket", ws => { liveSocket = ws; });
    await page.goto(server.url);
    await page.waitForFunction(() => live?.readyState === 1);
    const connections = [];
    page.on("websocket", (socket) => connections.push(socket.url()));
    let reloads = 0;
    page.on("framenavigated", frame => {
      if (frame === page.mainFrame()) reloads++;
    });
    await page.evaluate(() => new Promise(resolve => {
      // Sign-out reloads the document. Record the browser's close event before
      // the app navigates and discards the old socket's debugging target.
      live.addEventListener("close", event => {
        sessionStorage.setItem("observed-close", JSON.stringify({
          code: event.code,
          closed: event.target.readyState === WebSocket.CLOSED,
        }));
      }, { capture: true, once: true });
      live.addEventListener("message", event => {
        // The initial online snapshot can still be in flight. Wait for the
        // quiet browser’s own away acknowledgement before counting frames.
        const people = JSON.parse(event.data).presence;
        if (people?.length === 1 && people[0].away === true) resolve();
      });
      live.send(JSON.stringify({ away: true, editing: null }));
    }));
    assert.ok(liveSocket && !liveSocket.isClosed());
    let frames = 0;
    const native = process.env.VERITAS_TEST_NATIVE;
    const sql = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
    try {
      // Move only this disposable session's deadline past the live server clock.
      sql.exec("PRAGMA busy_timeout=4000");
      const table = native ? "preview_sessions" : "sessions";
      assert.equal(sql.prepare(`UPDATE ${table} SET ${deadline}=0`).run().changes, 1);
    } finally {
      sql.close();
    }
    liveSocket.on("framereceived", () => frames++);
    await page.waitForSelector(".gate [name=username]", { timeout: 8000 });
    await pause(2500);
    assert.equal(await page.innerText(".gate [role=alert]"), "Your session ended. Sign in again.");
    assert.equal(connections.length, 0, "Unexpected reconnection");
    assert.equal(frames, 0, "Unexpected frame after expiry");
    assert.ok(liveSocket.isClosed());
    assert.equal(reloads, 1);
    const close = await page.evaluate(() => JSON.parse(sessionStorage.getItem("observed-close")));
    assert.deepEqual(close, { code: 4401, closed: true });
    assert.equal(await page.locator(".gate [name=password]").isVisible(), true);
    assert.equal(await page.locator("header").count(), 0);
  });
}
