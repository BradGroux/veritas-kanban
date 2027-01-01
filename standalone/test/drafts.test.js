import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { webkit } from "playwright";
import { start, signup, synced } from "./support.js";

async function setup(t, personal = true, width = 1100) {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t, process.env.TEST_WEBKIT && webkit);
  const context = await browser.newContext({
    viewport: { width, height: 710 },
  });
  const url = server.url + (personal ? "/?personal" : "");
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  const open = async (first = false) => {
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    page.on("pageerror", (e) => errors.push(e.message));
    if (first && !personal) await signup(page, url);
    else await page.goto(url);
    await page.waitForSelector("header");
    await synced(page);
    return page;
  };
  return { page: await open(true), open, server };
}
const click = (p, key) =>
  p
    .locator('[data-a="' + key + '"]:visible')
    .first()
    .click();
const shelf = async (p) => {
  await click(p, "go:mine");
  await click(p, "tab:4");
};
const button = (p, name) =>
  p.getByRole("button", { name, exact: true }).first();
async function reference(p) {
  await click(p, "go:library");
  await click(p, "tab:4");
  await click(p, "editReference");
  await p.fill(".screen [name=title]", "Notes");
  await p.fill(".screen [name=summary]", "Before shipping");
  await p.fill(".screen [name=body]", "Draft content");
}
for (const personal of [true, false])
  test(
    "Back, navigation, crash recovery and acknowledged save on " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const { page: p, open } = await setup(t, personal);
      await reference(p);
      await p
        .locator("[name=body]")
        .evaluate((el) => el.setSelectionRange(2, 6));
      await p.locator("#save-status", { hasText: "Draft saved" }).waitFor();
      await p.click("header [data-a=close]");
      await shelf(p);
      assert.equal(await p.locator(".draft-row").count(), 1);
      await button(p, "Resume").click();
      assert.deepEqual(
        await p.evaluate(() => [
          document.activeElement.name,
          document.activeElement.selectionStart,
          document.activeElement.selectionEnd,
        ]),
        ["body", 2, 6],
      );
      await p.fill("[name=body]", "Recovered content");
      await click(p, "go:mine");
      await click(p, "tab:4");
      await button(p, "Resume").click();
      await p.fill("[name=body]", "Latest change");
      await p.locator("#save-status", { hasText: "Draft saved" }).waitFor();
      const other = await open();
      await shelf(other);
      await button(other, "Resume").click();
      assert.equal(await other.inputValue("[name=body]"), "Latest change");
      await other.click(".screen button.primary");
      await synced(other);
      await other.locator("#save-status", { hasText: /^Saved$/ }).waitFor();
      await shelf(other);
      assert.equal(await other.locator(".draft-row").count(), 0);
    },
  );
test("Cancel, discard and Undo keep independent drafts separate", async (t) => {
  const { page: p } = await setup(t);
  await reference(p);
  await button(p, "Cancel").click();
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 0);
  await reference(p);
  await p.keyboard.press("Escape");
  await click(p, "editReference");
  await p.fill("[name=title]", "Separate");
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 2);
  await button(p, "Discard").click();
  assert.equal(await p.locator(".draft-row").count(), 1);
  await button(p, "Undo").click();
  assert.equal(await p.locator(".draft-row").count(), 2);
});
test("Reload and resume preserve checklist caret, expanded section and scroll", async (t) => {
  const { page: p } = await setup(t);
  await click(p, "new");
  await p.fill(".compose-title", "Draft task");
  await p.locator("[data-adapt] summary").click();
  await p.fill(".step-value", "Verify state");
  await p.locator(".step-value").evaluate((el) => {
    el.setSelectionRange(4, 4);
    scrollTo(0, 160);
  });
  await synced(p);
  const before = await p.evaluate(() => scrollY);
  assert.ok(before > 0);
  await p.reload();
  await p.waitForSelector(".step-value");
  assert.deepEqual(
    await p.evaluate(() => [
      document.activeElement.selectionStart,
      document.querySelector("[data-adapt]").open,
      scrollY,
    ]),
    [4, true, before],
  );
  await shelf(p);
  await button(p, "Resume").click();
  assert.equal(await p.inputValue(".step-value"), "Verify state");
  assert.equal(await p.locator("[data-adapt]").evaluate((d) => d.open), true);
  await p.click(".task-actions .primary");
  await synced(p);
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 0);
});
test("Archived task undo keeps both history entries and Library removal can be undone", async (t) => {
  const { page: p } = await setup(t, false);
  await click(p, "new");
  await p.fill(".compose-title", "Archive this");
  await p.click(".task-actions .primary");
  await synced(p);
  await click(p, "more");
  await click(p, "archive");
  await synced(p);
  assert.equal(await p.evaluate(() => db.tasks[0].bin), "archive");
  await button(p, "Undo").click();
  await synced(p);
  await p.reload();
  await p.waitForSelector("header");
  assert.equal(await p.evaluate(() => db.tasks[0].bin), "");
  assert.match(
    await p.evaluate(() => JSON.stringify(db.tasks[0].events)),
    /Archived from.*Restored from/,
  );
  await reference(p);
  await p.click(".screen button.primary");
  await synced(p);
  await button(p, "Remove").click();
  await p.click(".screen button.primary");
  await synced(p);
  await button(p, "Undo").click();
  await synced(p);
  assert.equal(
    await p.evaluate(() => resourcesOf("Reference")[0].name),
    "Notes",
  );
});
test("Closing chat before the draft timer fires still stores a recovery copy", async (t) => {
  const { page } = await setup(t);
  const result = await page.evaluate(() => {
    openChat(false);
    const input = dock.querySelector("textarea");
    input.value = "Unsent release note";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    closeChat();
    return [document.querySelector("#save-status").textContent, draftShelf.records().map(r => r.text)];
  });
  assert.deepEqual(result, ["Draft saved", ["Unsent release note"]]);
});

test("Board delivery clears only its own draft notice", async (t) => {
  const { page } = await setup(t, false);
  await page.evaluate(() => openChat(true));
  await page.fill("[data-form=room] textarea", "Check the last page");
  await page.evaluate(() => dock.querySelector("form").requestSubmit());
  await page.locator(".chat-log").getByText("Check the last page").waitFor();
  assert.equal(await page.textContent("#save-status"), "");
  assert.equal(await page.evaluate(() => draftShelf.records().length), 0);

  await page.fill("[data-form=room] textarea", "Another message");
  await page.locator("#save-status", { hasText: "Draft saved" }).waitFor();
  await page.evaluate(() => draftShelf.delivered("unrelated"));
  assert.equal(await page.textContent("#save-status"), "Draft saved");
});

test("Chat drafts resume only in the intended conversation", async (t) => {
  const { page: p, open } = await setup(t, false);
  await click(p, "go:chat");
  await p.fill("[data-form=chat] textarea", "Private draft");
  await click(p, "room");
  await p.fill("[data-form=room] textarea", "Shared draft");
  await p.locator("#save-status", { hasText: "Draft saved" }).waitFor();
  const other = await open();
  await shelf(other);
  assert.equal(await other.locator(".draft-row").count(), 2);
  await other
    .locator(".draft-row", { hasText: "Private chat" })
    .getByText("Resume")
    .click();
  assert.equal(
    await other.inputValue("[data-form=chat] textarea"),
    "Private draft",
  );
  await click(other, "chatClose");
  await shelf(other);
  await other
    .locator(".draft-row", { hasText: "Board chat" })
    .getByText("Resume")
    .click();
  assert.equal(
    await other.inputValue("[data-form=room] textarea"),
    "Shared draft",
  );
});

test("No false save indication on a failed write, retry clears the draft only after acknowledgement", async (t) => {
  const { page: p } = await setup(t);
  await reference(p);
  await p.evaluate(() => {
    const real = browserBoard.api.bind(browserBoard);
    browserBoard.api = (path, data) => {
      if (path === "save") {
        browserBoard.api = real;
        throw Error("Unavailable");
      }
      return real(path, data);
    };
  });
  await p.click(".screen button.primary");
  await button(p, "Retry").waitFor();
  assert.equal(await p.evaluate(() => draftShelf.records().length), 1);
  assert.match(await p.textContent("#save-status"), /not saved/);
  await button(p, "Retry").click();
  await synced(p);
  assert.equal(await p.evaluate(() => draftShelf.records().length), 0);
  await p.context().setOffline(true);
  await p.locator("#save-status", { hasText: "Offline" }).waitFor();
});

test("Drafts stay separate between tabs, and discarded passwords never enter the shelf", async (t) => {
  const { page: p, open } = await setup(t, false);
  await reference(p);
  await shelf(p);
  const other = await open();
  await shelf(other);
  await button(other, "Resume").click();
  await button(p, "Resume").click();
  await other.fill("[name=body]", "From other tab");
  await shelf(other);
  await p.fill("[name=body]", "From this tab");
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 2);
  await p.evaluate(() => action("password"));
  await p.fill("[name=current]", "secret-test-field");
  await p.click("header [data-a=close]");
  assert.equal(
    await p.evaluate(() =>
      JSON.stringify(localStorage).includes("secret-test-field"),
    ),
    false,
  );
});

test("Narrow screens keep My work, draft controls and Undo in bounds", async (t) => {
  const { page: p } = await setup(t, true, 320);
  await p.click("header [data-a=menu]");
  await click(p, "go:library");
  await click(p, "tab:4");
  await click(p, "editReference");
  await p.fill(".screen [name=title]", "Review".repeat(15));
  await p.click("header [data-a=close]");
  await p.click("header [data-a=menu]");
  await shelf(p);
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth),
    320,
  );
  await button(p, "Discard").click();
  await button(p, "Undo").waitFor();
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth),
    320,
  );
});

test("Bulk undo restores both tasks and a changed board invalidates undo", async (t) => {
  const { page: p } = await setup(t);
  for (const title of ["First", "Second"]) {
    await click(p, "new");
    await p.fill(".compose-title", title);
    await p.click(".task-actions .primary");
    await synced(p);
    await click(p, "back");
  }
  await click(p, "options");
  await click(p, "bulk");
  await p.locator('[data-change^="pick:"]').first().click();
  await p.locator('[data-change^="pick:"]').last().click();
  await click(p, "archiveMany");
  await p.click('[data-form="archiveMany"] .primary');
  await synced(p);
  assert.deepEqual(await p.evaluate(() => db.tasks.map((t) => t.bin)), [
    "archive",
    "archive",
  ]);
  await button(p, "Undo").click();
  await synced(p);
  assert.deepEqual(await p.evaluate(() => db.tasks.map((t) => t.bin)), [
    "",
    "",
  ]);
  await click(p, "open:1");
  await click(p, "more");
  await click(p, "archive");
  await synced(p);
  await p.evaluate(() => {
    db.tasks[0].title = "Newer title";
    save();
  });
  await synced(p);
  await button(p, "Undo").click();
  assert.equal(
    await p.evaluate(() => db.tasks.find((t) => t.id === 1).bin),
    "archive",
  );
  assert.equal(await p.evaluate(() => db.tasks[0].title), "Newer title");
});
test("Shared sign-out removes recovery copies for that workspace", async (t) => {
  const { page: p } = await setup(t, false);
  await reference(p);
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 1);
  await p.evaluate(() => teamAction("logout"));
  await p.waitForSelector(".gate");
  assert.equal(
    await p.evaluate(() =>
      Object.keys(localStorage).some((k) => k.includes(".draft.")),
    ),
    false,
  );
});
test("Settings directory drafts reopen in the right editor", async (t) => {
  const { page: p } = await setup(t);
  await p.evaluate(() => visitSettings("board", ""));
  const layout = p.locator("[data-form=boardDefaults] select");
  await layout.selectOption({ index: 1 });
  const chosen = await layout.inputValue();
  await shelf(p);
  await button(p, "Resume").click();
  assert.equal(await layout.inputValue(), chosen);
  await button(p, "Cancel").click();
  await shelf(p);
  assert.equal(await p.locator(".draft-row").count(), 0);
});

test("Shared drafts survive offline reconnect but expire without replaying a write", async (t) => {
  const { page, server } = await setup(t, false, 390);
  const { DatabaseSync } = await import("node:sqlite");
  const { join } = await import("node:path");
  const native = Boolean(process.env.VERITAS_TEST_NATIVE);
  const personal = await page.context().newPage();
  personal.setDefaultTimeout(5500);
  await personal.goto(server.url + "/?personal");
  await personal.waitForSelector("header");
  await personal.click("header [data-a=menu]");
  await reference(personal);
  await personal.fill("[name=body]", "Personal release notes");
  await personal.waitForFunction(() =>
    Object.values(localStorage).some((v) =>
      v.includes("Personal release notes"),
    ),
  );
  await page.click("header [data-a=menu]");
  await reference(page);
  await page.locator("#save-status", { hasText: "Draft saved" }).waitFor();
  let writes = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/api/save")) writes++;
  });
  await page.context().setOffline(true);
  await page.fill("[name=body]", "Private unpublished notes");
  await page.waitForFunction(() =>
    Object.values(localStorage).some((v) =>
      v.includes("Private unpublished notes"),
    ),
  );
  await page.context().setOffline(false);
  await page.reload();
  await page.waitForSelector("header");
  if (!(await page.locator(".screen [name=body]").isVisible())) {
    await page.click("header [data-a=menu]");
    await shelf(page);
    await button(page, "Resume").click();
  }
  assert.equal(
    await page.inputValue("[name=body]"),
    "Private unpublished notes",
  );
  assert.equal(writes, 0);
  const sql = new DatabaseSync(join(server.dir, native ? "veritas-rust.sqlite" : "veritas.sqlite"));
  try {
    sql.exec("PRAGMA busy_timeout=4000");
    const table = native ? "preview_sessions" : "sessions";
    assert.equal(sql.prepare(`UPDATE ${table} SET expires=1`).run().changes, 1);
  } finally {
    sql.close();
  }
  await page
    .evaluate(() => syncWorkspace())
    .catch((err) => {
      if (!/Execution context was destroyed/.test(err.message)) throw err;
    });
  await page.waitForSelector(".gate [name=username]");
  assert.equal(
    await page.evaluate(() =>
      Object.values(localStorage).some((v) =>
        v.includes("Private unpublished notes"),
      ),
    ),
    false,
  );
  assert.equal(writes, 0);
  await personal.reload();
  await personal.waitForSelector("header");
  if (!(await personal.locator(".screen [name=body]").isVisible())) {
    await personal.click("header [data-a=menu]");
    await shelf(personal);
    await button(personal, "Resume").click();
  }
  assert.equal(
    await personal.inputValue("[name=body]"),
    "Personal release notes",
  );
});

test("A failed draft stays in the editor until an explicit decision", async (t) => {
  const { page } = await setup(t);
  const native = [];
  page.on("dialog", async dialog => { native.push(dialog.type()); await dialog.dismiss(); });
  await reference(page);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.includes("draft.")) throw new Error("Storage unavailable");
      return write.call(this, key, value);
    };
  });
  await page.fill(".screen [name=body]", "Unsaved changes");
  await click(page, "go:mine");
  await button(page, "Keep editing").click();
  assert.equal(await page.inputValue(".screen [name=body]"), "Unsaved changes");
  await click(page, "go:mine");
  await button(page, "Discard draft").click();
  await page.waitForSelector(".screen [name=body]", {state:"detached"});
  assert.deepEqual(native, []);
});

test("About uses the workspace and Escape restores sidebar focus", async t => {
  const { page } = await setup(t);
  const about = page.locator("[data-about]:visible").first();
  await about.focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("body > dialog.review-page[open]");
  assert.equal(await page.locator(":modal").count(), 0);
  assert.equal(await page.locator("#app > aside[inert]").count(), 1);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#app > aside:not([inert])");
  assert.ok(await about.evaluate(el => el === document.activeElement));
});

test("Retry returns control to the board after a failed save", async t => {
  const { page } = await setup(t, false);
  await page.evaluate(() => {
    const original = api;
    api = async (...args) => {
      api = original;
      throw Error("Temporary connection failure");
    };
    save();
  });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await synced(page);
  await page.waitForSelector("#app > aside:not([inert])");
  await click(page, "go:library");
  await page.waitForSelector("header h1:text-is('Library')");
});

for (const [move, bin] of [["archive", "archive"], ["defer", "backlog"]]) {
  test(`Returning a task from ${bin} clears its old Undo only on success`, async (t) => {
    const { page: p } = await setup(t);
    await click(p, "new");
    await p.fill(".compose-title", "Return to board");
    await p.click(".task-actions .primary");
    await synced(p);
    await click(p, "more");
    await click(p, move);
    await synced(p);
    await button(p, "Undo").waitFor();
    const review = () => p.evaluate(() => returnToBoard(db.tasks[0]));
    await review();
    await p.locator("dialog[open]").getByText("Cancel", { exact: true }).click();
    assert.equal(await p.evaluate(() => db.tasks[0].bin), bin);
    assert.equal(await button(p, "Undo").count(), 1);
    await review();
    await p.click("dialog[open] .primary");
    await p.waitForFunction(() => !db.tasks[0].bin);
    assert.equal(await p.locator(".undo-notice").count(), 0);
  });
}

test("Draft storage events during startup wait for the session", async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { promise, resolve } = Promise.withResolvers();
  await page.route("**/session.js", async (route) => {
    await promise;
    await route.continue();
  });
  const loading = page.goto(server.url + "/?personal");
  try {
    await page.waitForSelector("#save-status", { state: "attached" });
    await page.evaluate(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "vk-change" }));
    });
  } finally {
    resolve();
  }
  await loading;
  await page.waitForSelector("header");
  await synced(page);
  assert.deepEqual(errors, []);
});
