import test from "node:test";
import assert from "node:assert/strict";
import { launch, openBoard, start, synced, watchPage } from "./support.js";

const requests = {
  change: [
    "Add three tasks for launching a bakery website",
    "Please add tasks for the open house",
    "Can you create some tasks to plan the launch?",
    "Assign all open tasks to Sam",
    "Mark the blocked tasks as done",
    "Move every task to In progress",
    "Delete the finished tasks",
    "I need five tasks for the menu redesign",
    "Show the open tasks and assign them to me",
    "Rename my tasks so they start with a verb",
    "Help me organize the tasks by status",
    "Could you set a due date on all tasks",
    "What is blocked? Then move the tasks to Friday",
  ],
  summary: [
    "Summarize open work",
    "What's blocked?",
    "What’s next?",
    "How many tasks are open in Bakery?",
    "Show me the open tasks",
    "Give me a quick summary of the tasks",
    "Update me on open work",
    "Write a summary of the open tasks",
    "What is the status of this project?",
  ],
  other: [
    "Which tasks are overdue?",
    "Who owns the pricing tasks?",
    "How long will the open tasks take?",
    "What is the status of the checkout?",
    "Which tasks did we finish last week?",
    "What's the weather?",
  ],
  sop: ["Draft an SOP", "Turn these tasks into an SOP"],
};

test("Board tools never answer a different question", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const personal of [false, true]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    watchPage(t, page);
    await openBoard(page, host.url, personal);
    await page.evaluate(() => {
      db.projects.splice(0, db.projects.length, "Bakery");
      db.tasks.splice(0, db.tasks.length, { id: 1, title: "Order flour", p: 0, type: 0, priority: 2, owner: -1, reviewer: -1, s: 0,
        minutes: 0, bin: "", date: "", desc: "", checks: [], events: [], output: "" });
      commit();
      p = 0; go("project", 0);
    });
    await synced(page);
    const wrong = await page.evaluate((requests) => Object.entries(requests).flatMap(([kind, list]) =>
      list.filter((text) => boardRequest(text, "Bakery") !== kind).map((text) => `${text} → ${boardRequest(text, "Bakery")}`)), requests);
    assert.deepEqual(wrong, []);

    await page.locator(".chat-launch").first().click();
    const ask = async (text) => {
      const count = await page.locator(".chat-log .turn").count();
      await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await page.waitForFunction((n) => document.querySelectorAll(".chat-log .turn").length === n, count + 2);
      return page.locator(".chat-log .turn").last();
    };
    const reply = await ask(requests.change[0]);
    assert.match(await reply.textContent(), /Nothing changed/);
    assert.doesNotMatch(await reply.textContent(), /open task/);
    assert.equal(await page.evaluate(() => db.tasks.length), 1);
    if (process.env.CHAT_SHOT && !personal) await page.screenshot({ path: process.env.CHAT_SHOT });
    const setup = page.getByRole("button", { name: "Set up an AI provider" });
    assert.equal(await setup.count(), personal ? 0 : 1);

    // A question it can answer leaves no stale buttons behind.
    assert.match(await (await ask("What's blocked?")).textContent(), /Bakery has 0 blocked tasks/);
    assert.match(await (await ask("Summarize open work")).textContent(), /Order flour/);
    assert.equal(await page.locator(".chat-log").getByRole("button", { name: "New task" }).count(), 0);
    assert.match(await (await ask("Which tasks are overdue?")).textContent(), /can’t answer that/);
    if (!personal) {
      await setup.click();
      await page.getByRole("heading", { name: "Providers & routing" }).first().waitFor();
      await page.locator(".chat-launch").first().click();
    }
    await page.locator(".chat-log").getByRole("button", { name: "New task" }).click();
    await page.getByLabel("Task title").waitFor();
    await page.close();
  }
});
