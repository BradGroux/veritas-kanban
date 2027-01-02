import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { credentials, start, synced, watchPage, openBoard } from "./support.js";

async function setup(t, width = 1440, personal = false) {
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({
    viewport: { width, height: 940 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6500);
  watchPage(t, page);
  await openBoard(page, server.url, personal);
  await page.evaluate(() => {
    db.tasks = Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      title: "Publish issue " + (i + 1),
      legacyId: "task_issue_" + (i + 1),
      desc: "Share the approved issue with members.",
      s: i % 2,
      p: 0,
      type: 0,
      owner: i === 1 ? -1 : 0,
      reviewer: -1,
      date: "",
      bin: "",
      minutes: 0,
      checks:
        i === 2
          ? []
          : [
              ["Confirm dates", false],
              ["Send pricing", false],
            ],
      events: [],
      block: i === 0 ? "Waiting on approval" : "",
    }));
    commit();
  });
  await synced(page);
  return {
    page,
    server,
    click: (a) =>
      page
        .locator('[data-a="' + a + '"]:visible')
        .first()
        .click(),
  };
}
async function capture(page, name) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  if (process.env.DRAWER_DIR) {
    await mkdir(process.env.DRAWER_DIR, { recursive: true });
    await page.screenshot({
      path: join(process.env.DRAWER_DIR, name + ".png"),
    });
  }
}
test("Filtered drawer retains scroll, origin, draft and order through expansion, keyboard, sections and Chat", async (t) => {
  const { page, click } = await setup(t);
  await page.selectOption("[name=filter]", "1");
  await synced(page);
  const from = page.locator('.card[data-a="open:11"]');
  await from.focus();
  const position = await page.evaluate(() => scrollY);
  assert.ok(position > 0);
  await from.press("Enter");
  assert.equal(await page.locator(".task-context button").count(), 19);
  assert.equal(await page.locator(".detail h1:focus").count(), 1);
  await page.fill("[data-form=comment] input", "Retain this draft");
  await capture(page, "drawer-plan");
  await click("expandTask");
  assert.equal(await page.locator(".task-context").count(), 0);
  await click("expandTask");
  await page.locator("[data-a=taskSections]").press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement.innerText),
    "Overview",
  );
  await page.keyboard.press("Escape");
  assert.ok(
    await page
      .locator("[data-a=taskSections]")
      .evaluate((el) => el === document.activeElement),
  );
  await click("section:Results");
  await click("section:History");
  assert.equal(
    await page.inputValue("[data-form=comment] input"),
    "Retain this draft",
  );
  await click("section:Plan");
  await page.click("[data-form=comment] button");
  await synced(page);
  await click("adjacent:1");
  assert.match(await page.innerText(".detail h1"), /13$/);
  await click("section:Chat");
  await page.waitForSelector(".chat-link");
  assert.match(await page.innerText(".chat-link"), /VK-13.*Confirm dates/s);
  await click("chatClose");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => scrollY), position);
  assert.ok(await from.evaluate((el) => el === document.activeElement));
  assert.equal(await page.inputValue("[name=filter]"), "1");
});
test("Old section and mode links land on authorized tasks, including empty checks and mobile handoff", async (t) => {
  const { page, server, click } = await setup(t, 320);
  const groups = {
    Overview: ["work", "overview"],
    Plan: [
      "plan",
      "details",
      "progress",
      "observations",
      "dependencies",
    ],
    Run: ["run", "workflow", "access", "agent"],
    Git: ["git"],
    Results: [
      "results",
      "attachments",
      "review",
      "verification",
      "evidence",
      "work-products",
      "changes",
    ],
    History: ["history", "timeline", "edits", "metrics"],
    Handoff: ["handoff"],
  };
  for (const [section, links] of Object.entries(groups)) {
    for (const key of links) {
      await page.goto(server.url + "/#task/task_issue_1?tab=" + key);
      await page.waitForFunction(
        (key) => typeof taskSection !== "undefined" && taskSection === key,
        section,
      );
      assert.match(
        await page.innerText(".task-summary"),
        /Waiting on approval/,
      );
      assert.equal(await page.innerText(".detail h1"), "Publish issue 1");
    }
  }
  await click("handoff");
  await page.fill("#actions textarea", "Ask Eli for final dates.");
  await page.click("#actions button.primary");
  await synced(page);
  await capture(page, "drawer-handoff-phone");
  await page.reload();
  await page.waitForSelector(".detail");
  assert.match(await page.innerText(".detail"), /Ask Eli/);
  await click("section:Plan");
  await click("unblock");
  await synced(page);
  assert.match(await page.innerText(".task-summary"), /Confirm dates/);
  await click("editCheck:1");
  await page.fill("#actions [name=title]", "Set deadline");
  await page.click("#actions summary");
  await page.selectOption("[name=checkPosition]", "0");
  await page.click("#actions button.primary");
  await synced(page);
  assert.match(await page.innerText(".task-summary"), /Set deadline/);
  await click("section:History");
  assert.match(await page.innerText(".detail"), /Blocker resolved/);
  await page.goto(server.url + "/#task/VK-3?tab=overview");
  await page.waitForSelector('.detail h1:has-text("issue 3")');
  assert.doesNotMatch(await page.innerText(".detail"), /NaN|Infinity/);
  await page.click(".back");
  assert.equal(new URL(page.url()).hash, "#project/1");
  await page.goto(server.url + "/?task=1000&tab=history");
  await page.getByRole("heading", { name: "Page unavailable" }).waitFor();
  assert.match(await page.innerText(".screen"), /This task is unavailable/);
});
test("Source bytes never satisfy deliverables, prior products and approval evidence survive reload", async (t) => {
  const { page, click } = await setup(t);
  await click("open:3");
  await click("section:Results");
  await click("requirement");
  await page.fill("#actions [name=title]", "Pricing");
  await page.click("#actions button.primary");
  await synced(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    click("chooseSource"),
  ]);
  await chooser.setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Notes only"),
  });
  await page.waitForSelector('[data-a="source:0"]');
  await synced(page);
  await click("complete");
  assert.match(await page.innerText("#toast"), /pending/);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    click("source:0"),
  ]);
  assert.equal(await readFile(await download.path(), "utf8"), "Notes only");
  for (const text of ["Draft", "Final pricing"]) {
    await click("output");
    await page.fill(".screen textarea", text);
    await page.click(".screen button.primary");
    await synced(page);
  }
  await click("deliver:0");
  await synced(page);
  await click("review");
  await synced(page);
  await click("approve");
  await page.click(".screen button.primary");
  await synced(page);
  await page.reload();
  await page.waitForSelector(".detail");
  assert.equal(await page.evaluate(() => task().id), 3);
  await click("section:Results");
  const deliveryText = await page.innerText(".detail");
  assert.match(deliveryText, /Delivered · Version 2/);
  assert.match(deliveryText, /Draft/);
  assert.match(deliveryText, /Approved/);
  await page.locator(".detail summary").last().click();
  assert.match(
    await page.innerText(".detail details"),
    /Pricing · Version 2/,
  );
  await capture(page, "drawer-results");
});
test("Personal edits recover after a failed save without losing text", async (t) => {
  const { page, click } = await setup(t, 390, true);
  await click("open:1");
  await click("edit:description");
  await page.fill("#actions textarea", "Recovered draft");
  await page.evaluate(() => {
    const original = browserBoard.api.bind(browserBoard);
    browserBoard.api = (path, data) => {
      if (path === "save") {
        browserBoard.api = original;
        throw Error("Unavailable");
      }
      return original(path, data);
    };
  });
  await page.click("#actions button.primary");
  await page.getByText("Retry", { exact: true }).click();
  await synced(page);
  await page.reload();
  await page.waitForSelector(".detail");
  assert.equal(await page.evaluate(() => task().id), 1);
  assert.match(await page.innerText(".detail"), /Recovered draft/);
});
test("Published task path survives a cold sign-in and respects the selected workspace", async (t) => {
  const { page, server } = await setup(t);
  const other = await (await browserFor(t)).newPage();
  other.setDefaultTimeout(5000);
  await other.goto(server.url + "/task/task_issue_3?tab=work-products");
  await other.waitForSelector(".gate form");
  assert.equal(await other.locator(".detail").count(), 0);
  await other.fill("[name=username]", credentials.username);
  await other.fill("[name=password]", credentials.password);
  await other.click(".gate button.primary");
  await other.waitForSelector('.detail h1:has-text("issue 3")');
  await other.waitForSelector(
    '.task-tools [data-a="section:Results"][aria-current]',
  );
  await other.goto(server.url + "/tasks/VK-1?mode=History");
  await other.waitForSelector(
    '.task-tools [data-a="section:History"][aria-current]',
  );
  await other.goto(
    server.url + "/task/task_issue_3?personal&tab=work-products",
  );
  await other.getByRole("heading", { name: "Page unavailable" }).waitFor();
  assert.equal(await other.locator(".detail").count(), 0);
});

for (const personal of [true, false])
  test(
    "Review, refresh and copy a handoff on " +
      (personal ? "personal" : "team") +
      " board",
    async (t) => {
      const { page, click } = await setup(t, personal ? 320 : 1280, personal);
      if (personal) await page.context().setOffline(true);
      await page.evaluate(() => {
        window.copied = [];
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async (text) => window.copied.push(text) },
        });
        Object.assign(db.tasks[0], {
          date: "2031-01-03",
          owner: -1,
          output: "Internal draft content",
          links: [{ v: 1, kind: "related", target: 2 }],
          checks: [
            ["Finished item", true],
            ["Confirm dates", false],
          ],
        });
        db.tasks[1].output = "Internal calendar";
        commit();
      });
      await synced(page);
      await click("open:1");
      await page.evaluate(() => switchSection("Handoff"));
      const brief = page.locator(".handoff-text");
      const text = await brief.innerText();
      for (const value of [
        "2031-01-03",
        "Owner · Unassigned",
        "Confirm dates",
        "Waiting on approval",
        "Related to · VK-2",
        "Work product · Version 1",
      ])
        assert.ok(text.includes(value), value);
      assert.doesNotMatch(
        text,
        /Finished item|Internal draft|Internal calendar/,
      );
      assert.deepEqual(await page.evaluate(() => window.copied), []);
      assert.equal(await brief.locator("a").count(), 2);
      if (personal) {
        await page.evaluate(() => {
          db.dark = true;
          db.systemTheme = false;
          commit();
        });
        await synced(page);
      }
      await capture(page, personal ? "brief-phone" : "brief-desktop");
      await page.press("[data-a=copyBrief]", "Enter");
      await page.waitForSelector('[data-brief-status]:text("Brief copied")');
      const copied = await page.evaluate(() => window.copied);
      assert.equal(copied.length, 1);
      const boardURL = page.url().split("#")[0];
      for (const task of [1, 2])
        assert.ok(copied[0].includes(boardURL + "#task/" + task + "?tab=results"));
      assert.ok(copied[0].includes("#task/2?tab=results"));
      assert.equal(copied[0].replace(/ · http[^\s]+/g, ""), text);
      await click("unblock");
      await synced(page);
      assert.doesNotMatch(
        await brief.innerText(),
        /Waiting on approval|Blocked/,
      );
      await page.evaluate(() => {
        archiveTask(db.tasks[1]);
        const t = db.tasks[0];
        t.checks[1][1] = true;
        t.s = 3;
        commit();
      });
      await synced(page);
      const done = await brief.innerText();
      assert.match(done, /Status · Done/);
      assert.match(done, /Owner · Unassigned/);
      assert.doesNotMatch(
        done,
        /Confirm dates|Remaining|unfinished|2031|#task\/2|Waiting on approval/,
      );
      await page.evaluate(
        () =>
          (navigator.clipboard.writeText = async () => {
            throw Error("denied");
          }),
      );
      await click("copyBrief");
      await page.waitForSelector(
        '[data-brief-status]:text("Clipboard unavailable")',
      );
      const selected = await page.evaluate(() =>
        window.getSelection().toString(),
      );
      assert.ok(selected.includes("#task/1?tab=results"));
      assert.ok(!selected.includes("#task/2?tab=results"));
      assert.equal(selected.replace(/ · http[^\s]+/g, ""), done);
      await brief.locator("a").click();
      await page.waitForFunction(() => taskSection === "Results" && id === 1);
    },
  );
test("A task switch during handoff verification cancels copying", async (t) => {
  const { page, click } = await setup(t);
  await click("open:1");
  await page.evaluate(() => {
    switchSection("Handoff");
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => window.copied.push(text) },
    });
    const verify = latestWorkspace;
    latestWorkspace = async () => {
      const result = await verify();
      await new Promise((resolve) => (window.finishBrief = resolve));
      return result;
    };
  });
  await click("copyBrief");
  await page.waitForFunction(() => !!window.finishBrief);
  await page.evaluate(() => {
    openTask(2);
    window.finishBrief();
  });
  await page.waitForSelector('article h1:text("Publish issue 2")');
  assert.deepEqual(await page.evaluate(() => window.copied), []);
});
test("An update from another client requires review before copying a brief", async (t) => {
  const { page, click } = await setup(t);
  await click("open:1");
  await page.evaluate(() => {
    switchSection("Handoff");
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (s) => window.copied.push(s) },
    });
    const check = latestWorkspace;
    latestWorkspace = async () => {
      latestWorkspace = check;
      const state = await check();
      const data = workspace(state);
      delete data.tasks[0].block;
      data.tasks[0].date = "2032-05-04";
      await api("save", {
        data,
        revision: state.revision,
        version: state.version,
        mutation: crypto.randomUUID(),
        name: data.people[me],
      });
      return check();
    };
  });
  await click("copyBrief");
  await page.waitForSelector('.handoff-text:text("2032-05-04")');
  assert.deepEqual(await page.evaluate(() => window.copied), []);
  await click("copyBrief");
  await page.waitForSelector('[data-brief-status]:text("Brief copied")');
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /2032-05-04/);
  assert.doesNotMatch(copied[0], /Waiting on approval/);
  await page.evaluate(() => {
    const check = latestWorkspace;
    latestWorkspace = async () => {
      latestWorkspace = check;
      const state = await check();
      const data = workspace(state);
      data.tasks[0].s = 3;
      for (const step of data.tasks[0].checks) step[1] = true;
      await api("save", { data, revision: state.revision, version: state.version,
        mutation: crypto.randomUUID(), name: data.people[me] });
      return check();
    };
  });
  await click("copyBrief");
  await page.waitForSelector('.handoff-text:text("Status · Done")');
  assert.deepEqual(await page.evaluate(() => window.copied), copied);
  assert.doesNotMatch(await page.innerText(".handoff-text"), /Waiting on approval|Remaining checks|Due ·/);
});

test("Current task uses a quiet surface without an edge stripe in either theme", async (t) => {
  const { page, click } = await setup(t, 1710, true);
  await click("open:1");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((dark) => {
      db.dark = dark;
      render();
    }, theme === "dark");
    const current = page.locator(".task-context button[aria-current]");
    await page.keyboard.press("Tab");
    await current.focus();
    const style = await current.evaluate((el) => {
      const css = getComputedStyle(el);
      return {
        shadow: css.boxShadow,
        edge: css.borderLeftWidth,
        focus: css.outlineStyle,
        background: css.backgroundColor,
        rail: getComputedStyle(el.parentElement).backgroundColor,
      };
    });
    assert.equal(style.shadow, "none");
    assert.equal(style.edge, "0px");
    assert.notEqual(style.focus, "none");
    assert.notEqual(style.background, style.rail);
    await page.locator(".detail h1").focus();
    if (process.env.DRAWER_DIR)
      await page.locator(".task-context").screenshot({
        path: join(process.env.DRAWER_DIR, "selection-" + theme + ".png"),
      });
  }
});

for (const personal of [true, false])
  test(
    "Checklist checkboxes keep completion on " +
      (personal ? "personal" : "shared") +
      " boards",
    async (t) => {
      const { page, click } = await setup(t, personal ? 1710 : 390, personal);
      await page.evaluate((dark) => {
        db.dark = dark;
        render();
      }, personal);
      await click("open:1");
      const check = page.getByRole("checkbox", { name: "Confirm dates" });
      assert.equal(await page.getByRole("checkbox").count(), 2);
      assert.equal(await check.isChecked(), false);
      await check.press("Space");
      assert.equal(await check.isChecked(), true);
      assert.ok(await check.evaluate((e) => e === document.activeElement));
      assert.equal(
        await check.evaluate((e) => getComputedStyle(e).borderRadius),
        "5px",
      );
      assert.notEqual(
        await check.evaluate((e) => getComputedStyle(e, "::before").maskImage),
        "none",
      );
      await page.keyboard.press("Tab");
      await page.getByText("1 of 2", { exact: true }).first().waitFor();
      await synced(page);
      if (process.env.DRAWER_DIR)
        await page
          .locator(".check-line")
          .first()
          .locator("..")
          .screenshot({
            path: join(
              process.env.DRAWER_DIR,
              personal ? "check-dark.png" : "check-light.png",
            ),
          });
      await page.reload();
      await page.waitForSelector("header");
      if (!(await check.count())) await click("open:1");
      assert.equal(await check.isChecked(), true);
      await page.emulateMedia({ forcedColors: "active" });
      assert.notEqual(
        await check.evaluate((e) => getComputedStyle(e).appearance),
        "none",
      );
      await page.locator(".check-line label").first().click();
      assert.equal(await check.isChecked(), false);
      await synced(page);
      await page.evaluate(() => visitSettings("profile", ""));
      assert.ok((await page.getByRole("switch").count()) > 0);
      assert.equal(await page.getByRole("checkbox").count(), 0);
    },
  );

for (const width of [320, 1440])
  test(
    "Review links preserve the original rationale and evidence without replay at " +
      width,
    async (t) => {
      const { page, click, server } = await setup(t, width, width === 320);
      if (width === 320) await page.evaluate(() => action("theme"));
      await synced(page);
      await page.evaluate(() => openTask(3));
      const submit = async () => {
        await page.press(":is(.screen,.task-editor) button.primary", "Enter");
        await synced(page);
      };
      const section = async (key) => {
        await page.press('[data-a="section:' + key + '"]', "Enter");
      };
      const record = async (note, outcome) => {
        await click(
          "goal:record:" +
            (await page.evaluate(
              () => db.goalEvents[0].id + ":" + db.goalEvents[1].id,
            )),
        );
        await page.selectOption(".screen [name=outcome]", outcome);
        await page.fill(".screen [name=note]", note);
        await submit();
      };
      await click("taskSections");
      await section("Goals");
      await click("goal:create");
      await page.fill(":is(.screen,.task-editor) [name=title]", "Update the pricing page");
      await submit();
      await page.locator('[data-a^="goal:add:"]').first().click();
      await page.fill(":is(.screen,.task-editor) [name=title]", "Check the date");
      await submit();
      await section("Plan");
      await record("Friday was wrong", "Failed");
      await click("review");
      await synced(page);
      await click("revise");
      const alternatives = page.locator("[name=alternatives]");
      assert.ok(await alternatives.isHidden());
      await page.fill(".screen textarea", "Confirm the new date.");
      await alternatives.fill("Wait for the next edition.");
      await page.fill(".screen textarea", "");
      assert.ok(await alternatives.isVisible());
      await page.fill(".screen textarea", "Confirm the new date.");
      await submit();
      await click("output");
      await page.fill(".screen textarea", "Monday edition");
      await submit();
      await record("Monday confirmed", "Passed");
      await click("review");
      await synced(page);
      await click("approve");
      await submit();
      await section("Results");
      const panel = page.locator("vk-decisions");
      assert.match(
        await panel.innerText(),
        /No rationale recorded[\s\S]*Alternatives considered · Wait for the next edition/,
      );
      const before = await page.evaluate(() => task());
      const returned = '.decision[data-outcome="returned"]';
      const entry = panel.locator(returned);
      const original = await entry.innerText();
      const link = await entry.locator("a").first().getAttribute("href");
      assert.match(original, /Confirm the new date/);
      assert.match(original, /Superseded by/);
      assert.ok(await entry.locator("small").first().innerText());
      await section("History");
      const history = page.locator(returned);
      assert.equal(await history.count(), 1);
      assert.equal(await history.innerText(), original);
      assert.equal(await history.locator("a").first().getAttribute("href"), link);
      await history.locator("a").first().press("Enter");
      await page.waitForSelector(returned + ":focus");
      assert.equal(await entry.innerText(), original);
      assert.deepEqual(await page.evaluate(() => task()), before);
      await panel.locator("select").selectOption("returned");
      assert.equal(await panel.locator(".decision:visible").count(), 1);
      await panel
        .getByText("View evidence", { exact: true })
        .last()
        .press("Enter");
      await page.waitForSelector(".decision:focus details[open]");
      const proof = page.locator("vk-decisions details[open]");
      const initialProof = await proof.innerText();
      assert.match(initialProof, /Friday was wrong/);
      assert.doesNotMatch(initialProof, /Monday/);
      await page.reload();
      await page.waitForSelector("vk-decisions details[open]");
      assert.match(await proof.innerText(), /Friday was wrong/);
      assert.deepEqual(await page.evaluate(() => task()), before);
      const personal = width === 320 ? "personal&" : "";
      const decision = new URLSearchParams(
        new URL(page.url()).hash.split("?")[1],
      ).get("decision");
      assert.ok(decision);
      const checkId = await page.evaluate(() => db.goalEvents[1].id);
      await page.goto(
        server.url +
          "/tasks/VK-3?" +
          personal +
          "tab=goals&check=" +
          encodeURIComponent(checkId),
      );
      await page.waitForSelector("[data-goal-check]:focus");
      assert.equal(
        await page.getAttribute("[data-goal-check]:focus", "data-goal-check"),
        checkId,
      );
      await page.goto(
        server.url +
          "/?" +
          personal +
          "taskId=3&mode=results&decision=" +
          decision +
          "&proof=1",
      );
      await page.waitForSelector(".decision:focus details[open]");
      assert.match(await proof.innerText(), /Friday was wrong/);
      await page.click(".back");
      assert.equal(
        new URL(page.url()).search,
        width === 320 ? "?personal" : "",
      );
      await page.goto(
        server.url +
          "/task/3?" +
          personal +
          "tab=results&decision=" +
          decision +
          "&proof=1&unrelated=drop",
      );
      await page.waitForSelector(".decision:focus details[open]");
      assert.match(await proof.innerText(), /Friday was wrong/);
      assert.ok(!page.url().includes("unrelated"));
      assert.deepEqual(await page.evaluate(() => task()), before);
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document.querySelector("vk-decisions"), {
              runOnly: {
                type: "tag",
                values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"],
              },
            })
          ).violations.map((v) => v.id),
        ),
        [],
      );
      await panel.scrollIntoViewIfNeeded();
      await capture(page, "decision-" + width);
      await proof.getByText("Attempt 1", { exact: true }).press("Enter");
      const prior = page.locator("[data-result]:focus");
      const previousProof = await prior.innerText();
      assert.match(previousProof, /Friday was wrong/);
      assert.doesNotMatch(previousProof, /Monday confirmed/);
      await prior.getByText(/^Changes requested ·/).press("Enter");
      await page.waitForSelector('.decision[data-outcome="returned"]:focus details[open]');
      assert.match(await proof.innerText(), /Friday was wrong/);
      await panel.getByText(/Superseded by/).press("Enter");
      await page.waitForSelector(".decision:focus[data-outcome=approved]");
      await panel
        .locator(".decision:focus")
        .getByText("View evidence")
        .press("Enter");
      await page.waitForSelector(".decision:focus details[open]");
      const updatedProof = await proof.innerText();
      assert.match(updatedProof, /Monday confirmed/);
      assert.doesNotMatch(updatedProof, /Friday/);
      await proof.getByText("Attempt 2", { exact: true }).press("Enter");
      await page.waitForSelector("[data-result]:focus");
      assert.match(
        await page.innerText("[data-result]:focus"),
        /Monday confirmed/,
      );
      await page
        .locator("[data-result]:focus")
        .getByText(/^Approved ·/)
        .press("Enter");
      await page.waitForSelector(".decision:focus details[open]");
      assert.deepEqual(await page.evaluate(() => task()), before);
      if (width === 320) await click("menu");
      await click("go:inbox");
      await page.getByRole("button", { name: "Activity", exact: true }).press("Enter");
      await page.getByRole("button", { name: "Decisions and evidence" }).press("Enter");
      await page.locator(".report " + returned).getByText("View evidence").press("Enter");
      await page.waitForSelector(returned + ":focus details[open]");
      assert.match(await proof.innerText(), /Friday was wrong/);
      assert.deepEqual(await page.evaluate(() => task()), before);
      await page.evaluate(() => {
        const approved = task().events.find(e => e[3] === "decision" && e[1] === "Approved");
        approved.length = 4;
        approved[0] = 999;
        db.accounts[me].role = "viewer";
        render();
      });
      const missing = panel.locator('[data-outcome="approved"]');
      assert.match(await missing.innerText(), /Former reviewer[\s\S]*No rationale recorded[\s\S]*Review evidence unavailable/);
      assert.equal(await missing.getByRole("link", { name: "View evidence" }).count(), 0);
      const snapshot = await page.evaluate(() => task());
      await missing.locator("a").first().press("Enter");
      await page.waitForSelector('.decision[data-outcome="approved"]:focus');
      assert.deepEqual(await page.evaluate(() => task()), snapshot);
    },
  );

for (const personal of [true, false])
  test(
    "Refresh follows navigation away from a task link on a " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const { page, server, click } = await setup(t, 1440, personal);
      const base = server.url + (personal ? "/?personal" : "/");
      const link =
        base + (personal ? "#task/VK-3?tab=results" : "?taskId=3&mode=results");
      const check = async (n, section) => {
        await page.waitForSelector(".detail");
        assert.deepEqual(await page.evaluate(() => [task().id, taskSection]), [
          n,
          section,
        ]);
      };
      await page.goto(link);
      await check(3, "Results");
      await page.reload();
      await check(3, "Results");
      await click("section:History");
      await page.reload();
      await check(3, "History");
      await page.goto(link);
      await page.waitForSelector('[data-a="section:Results"][aria-current]');
      await click("neighbor:1");
      await check(1, "Plan");
      await page.reload();
      await check(1, "Plan");
    },
  );

test("All legacy task tabs resolve across five workspace modes and both task paths", async (t) => {
  // 4a72f7af task-detail-tabs.ts declares 18 IDs, including metrics.
  const modes = ["overview", "plan", "run", "results", "history"];
  const sections = {
    Overview: ["work"],
    Plan: ["details", "progress", "dependencies", "observations"],
    Run: ["workflow", "access", "agent"],
    Git: ["git"],
    Results: ["work-products", "changes", "attachments", "verification", "evidence", "review"],
    History: ["edits", "timeline", "metrics"],
  };
  assert.equal(new Set(Object.values(sections).flat()).size, 18);
  const { page, server } = await setup(t);
  const target = async (parameters, expected) => {
    for (const path of ["task", "tasks"]) {
      const response = await page.request.get(server.url + "/" + path + "/task_issue_1?" + parameters, {
        maxRedirects: 0,
      });
      assert.equal(response.status(), 302);
      const link = response.headers().location;
      assert.equal(link, "/#task/task_issue_1?" + parameters);
      await page.goto(server.url + "/#task/task_issue_2?tab=plan");
      await page.waitForFunction(() => task()?.id === 2 && taskSection === "Plan");
      await page.goto(server.url + link);
      await page.waitForFunction(
        section => task()?.id === 1 && taskSection === section,
        expected,
        { timeout: 4000 },
      );
      assert.equal(await page.innerText(".detail h1"), "Publish issue 1");
    }
  };
  await checkTaskDestinations(page, modes, sections, target);
});

for (const width of [320, 1440])
  test("Keyboard sections keep task status and evidence distinct at " + width, async t => {
    const { page } = await setup(t, width, width === 320);
    await page.locator('[data-a="open:1"]').first().press("Enter");
    const nav = page.locator(".task-tools nav");
    const more = page.locator("[data-a=taskSections]");
    const summary = page.locator(".task-summary .grow");
    const primary = ["Plan", width === 320 ? "Ask AI" : "Task chat", "Results", "History", "More"];
    const extra = ["Overview", "Run", "Handoff", "Git", "Goals"];
    assert.deepEqual((await nav.locator("button").allInnerTexts()).map(x => x.trim()), primary);
    const walk = async (group, names, target) => {
      await group.locator("button").first().focus();
      for (let i = 0; i < names.indexOf(target); i++) await page.keyboard.press("ArrowRight");
      assert.equal(await page.evaluate(() => document.activeElement.innerText.trim()), target);
      await page.keyboard.press("Enter");
    };
    for (const name of ["Overview", "Run", "Handoff", "Git", "Goals", "Results", "History", "Plan", primary[1]]) {
      if (extra.includes(name)) {
        await walk(nav, primary, "More");
        const menu = page.locator(".task-extra");
        assert.deepEqual(await menu.locator("button").allInnerTexts(), extra);
        await walk(menu, extra, name);
      } else await walk(nav, primary, name);
      assert.equal(await summary.innerText(), "Blocked · Waiting on approval");
      if (name === primary[1]) {
        assert.match(await page.innerText(".chat-link"), /Blocked · Waiting on approval/);
        await page.keyboard.press("Escape");
        assert.equal(await page.evaluate(() => document.activeElement.dataset.a), "section:Chat");
      } else {
        assert.equal(await page.evaluate(() => taskSection), name);
        assert.equal(await nav.locator('[aria-current="page"]:focus').count(), 1, name);
      }
      if (name === "Results")
        for (const label of ["Source files", "Expected deliverables", "Approval evidence"])
          assert.equal(await page.getByRole("heading", {name: label, exact:true}).count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    }
    if (width === 320) assert.equal(await page.locator(".task-context:visible").count(), 0);
    await page.locator("[data-a=unblock]").press("Enter");
    await synced(page);
    assert.match(await summary.innerText(), /Confirm dates/);
    await walk(nav, primary, "History");
    assert.match(await page.innerText(".detail"), /[Uu]nblocked|[Rr]esolved|[Cc]leared/);
    await page.evaluate(() => openTask(3));
    assert.doesNotMatch(await page.innerText(".detail"), /NaN|Infinity|undefined%/);
  });

for (const personal of [true, false])
  test("Task fields survive individual failed saves on " + (personal ? "personal" : "team"), async t => {
    const { page, click } = await setup(t, personal ? 390 : 1440, personal);
    await click("open:2");
    const edits = [
      ["owner", 0], ["s", 0], ["desc", "Coordinate launch support"],
      ["checks", "Confirm escalation contacts"], ["block", "Awaiting coverage"],
    ];
    const expected = {};
    for (const [field, value] of edits) {
      if (personal) await page.evaluate(() => {
        const original = browserBoard.api.bind(browserBoard);
        browserBoard.api = (path, data) => {
          if (path === "save") {
            browserBoard.api = original;
            throw Error("Unavailable");
          }
          return original(path, data);
        };
      });
      else await page.route("**/api/save", r => r.fulfill({
        status: 503, json: { error: "Retry later" }
      }), { times: 1 });
      if (field === "owner" || field === "s") {
        if (personal) await click("props");
        await page.selectOption("[data-change=" + field + "]", String(value));
      } else {
        if (field === "block") await click("more");
        await click(({ desc: "edit:description", checks: "editCheck:0", block: "block" })[field]);
        const editor = page.locator(field === "block" ? "[data-form=block]" : "#actions");
        await editor.locator(field === "desc" ? "textarea" : "[name=title]").fill(value);
        await editor.locator("button.primary").click();
      }
      await page.getByText("Retry", { exact: true }).click();
      await synced(page);
      await page.reload();
      await page.waitForSelector(".detail");
      expected[field] = value;
      const task = await page.evaluate(() => task());
      assert.equal(task.id, 2);
      for (const [key, saved] of Object.entries(expected))
        assert.equal(key === "checks" ? task.checks[0][0] : task[key], saved, key);
    }
  });

test("All task types lead with the plan and keep optional panels out of the way", async t => {
  const {page, click} = await setup(t);
  await click("open:2");
  for (const width of [320, 1440]) {
    await page.setViewportSize({width, height: 900});
    for (const simple of [true, false]) {
      for (const type of await page.evaluate(() => Array.from(db.types.keys()))) {
        await page.evaluate(({type, simple}) => {
          db.boardOnly = simple;
          task().type = type;
          render();
        }, { type, simple });
        assert.match(await page.innerText("article h1"), /Publish issue 2/);
        assert.match(await page.innerText(".task-summary"), /Confirm dates/);
        assert.match(await page.innerText("article .edit.muted"), /Share the approved issue/);
        for (const key of ["Plan", "Chat", "Results", "History"])
          assert.ok(await page.locator('[data-a="section:' + key + '"]').isVisible(), key);
        for (const name of ["Git", "Run", "Overview", "Workflow"])
          assert.equal(await page.locator('[data-a="section:' + name + '"]:visible').count(), 0, name);
        assert.equal(await page.locator('[data-a="approve"]:visible').count(), 0);
        await click("taskSections");
        for (const name of ["Git", "Run"])
          assert.equal(await page.locator('[data-a="section:' + name + '"]').isVisible(), !simple);
        assert.equal(await page.locator('[data-a="section:Workflow"]').count(), 0);
        await click("taskSections");
      }
    }
  }
});

test("Board only keeps hidden task sections out of legacy links and restores them on request", async (t) => {
  const { page, server } = await setup(t);
  for (const mode of ["board-only", "operations"]) {
    await page.evaluate(value => chooseProductMode(value), mode);
    await synced(page);
    for (const key of ["mode=run", "tab=workflow", "tab=access", "tab=agent", "tab=git"]) {
      await page.goto(server.url + "/#task/task_issue_2?tab=plan");
      await page.waitForFunction(() => task()?.id === 2 && taskSection === "Plan");
      await page.goto(server.url + "/#task/task_issue_1?" + key);
      const section = key === "tab=git" ? "Git" : "Run";
      const expected = mode === "board-only" ? "Overview" : section;
      await page.waitForFunction(name => task()?.id === 1 && taskSection === name, expected);
      assert.equal(await page.innerText(".detail h1"), "Publish issue 1");
      if (mode === "board-only") {
        assert.match(await page.innerText("#toast"), /hidden in Board only/);
        assert.equal(await page.locator("vk-attempts, #coding-provider").count(), 0);
      }
    }
  }
});

test("Earlier timeline links explain unavailable events without selecting an unrelated result", async (t) => {
  const { page, server } = await setup(t);
  for (const path of ["task", "tasks"]) {
    for (const params of ["event=event-1", "attempt=attempt-1", "event=event-1&attempt=attempt-1"]) {
      await page.goto(server.url + "/#task/task_issue_2?tab=plan");
      await page.waitForFunction(() => task()?.id === 2 && taskSection === "Plan");
      await page.goto(server.url + "/" + path + "/task_issue_1?tab=timeline&" + params);
      await page.waitForFunction(() => typeof task === "function" && task()?.id === 1 && taskSection === "History");
      assert.match(await page.innerText("#toast"), /6.4 backup/);
      assert.equal(await page.locator("[data-result]:focus").count(), 0);
    }
  }
});

test("A legacy Changes link opens the downloadable patch on Results", async t => {
  const { page, server } = await setup(t);
  const patch = "diff --git a/price.cjs b/price.cjs\n";
  await page.evaluate(text => {
    db.tasks[0].sources = [{ name: "order-total.patch", bytes: btoa(text) }];
    commit();
  }, patch);
  await synced(page);
  await page.goto(server.url + "/task/task_issue_1?mode=results&tab=changes");
  const file = page.getByRole("button", { name: "order-total.patch" });
  await file.waitFor();
  assert.equal(await page.evaluate(() => taskSection), "Results");
  const download = page.waitForEvent("download");
  await file.press("Enter");
  const item = await download;
  assert.equal(item.suggestedFilename(), "order-total.patch");
  assert.equal(await readFile(await item.path(), "utf8"), patch);
});

async function checkTaskDestinations(page, modes, sections, target) {
  const presets = process.env.VK_ALL_TASK_LINKS === "1"
    ? ["board-only", "agent-ready", "solo-coding", "pm-orchestration", "qa-review",
       "research", "operations", "advanced", "custom"]
    : [null];
  for (const preset of presets) {
    if (preset) {
      await page.evaluate(value => chooseProductMode(value), preset);
      await synced(page);
      assert.equal(await page.evaluate(() => db.productMode.selectedMode), preset);
    }
    const destination = section =>
      preset === "board-only" && ["Run", "Git"].includes(section) ? "Overview" : section;
    for (const mode of modes) {
      await target("mode=" + mode, destination(mode[0].toUpperCase() + mode.slice(1)));
      for (const [section, tabs] of Object.entries(sections)) {
        for (const tab of tabs) await target("tab=" + tab + "&mode=" + mode, destination(section));
      }
    }
  }
}

test("Restore as draft stays compact and opens a copy of the earlier work", async (t) => {
  const { page, click } = await setup(t, 1440, true);
  await page.evaluate(() => {
    db.tasks[0].output = "Corrected result";
    db.tasks[0].versions = ["First attempt"];
    commit();
  });
  await synced(page);
  await click("open:1");
  const restore = page.getByRole("button", { name: "Restore as draft" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      await page.evaluate((dark) => {
        db.dark = dark;
        render();
      }, dark);
      await restore.scrollIntoViewIfNeeded();
      assert.ok(await restore.evaluate((button) => {
        const note = button.closest(".note");
        const text = note.querySelector("p").getBoundingClientRect();
        const action = button.getBoundingClientRect();
        return action.left === text.left && action.right < text.right &&
          action.top >= text.bottom && action.right <= innerWidth;
      }));
      await capture(page, "restore-" + width + (dark ? "-dark" : "-light"));
    }
  }
  await restore.click();
  assert.equal(await page.inputValue(".screen textarea"), "First attempt");
  assert.equal(await page.evaluate(() => task().output), "Corrected result");
});

test("Completed SOP tasks keep keyboard focus clear of dividers and actions sized to their labels", async (t) => {
  const { page, click } = await setup(t, 1280, true);
  await click("go:library");
  await click("tab:1");
  await click("startSop:1");
  await page.fill(".screen [name=title]", "Update the pricing page");
  await page.click(".screen button.primary");
  await synced(page);
  await page.evaluate(() => {
    db.automation = true;
    db.boardOnly = false;
    task().checks.forEach((check) => (check[1] = true));
    task().s = 3;
    render();
  });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((dark) => {
        db.systemTheme = false;
        db.dark = dark;
        render();
        scrollTo(0, 0);
      }, theme === "dark");
      assert.equal(await page.locator("body.dark").count(), Number(theme === "dark"));
      // Come from the previous control so the focus ring shows.
      await page.locator('article [data-a="taskSop"]').focus();
      await page.keyboard.press("Shift+Tab");
      for (const key of ["taskSop", "section:Workflow"]) {
        await page.keyboard.press("Tab");
        const focus = await page.evaluate(() => {
          const button = document.activeElement;
          const css = getComputedStyle(button);
          const divider = button.closest("section").previousElementSibling.getBoundingClientRect();
          return {
            action: button.dataset.a,
            ring: css.outlineStyle,
            clearance: button.getBoundingClientRect().top - divider.bottom -
              parseFloat(css.outlineWidth) - parseFloat(css.outlineOffset),
          };
        });
        assert.equal(focus.action, key);
        assert.notEqual(focus.ring, "none");
        assert.ok(focus.clearance > 0, JSON.stringify(focus));
      }
      await capture(page, "sop-plan-" + width + "-" + theme);
      if (width <= 1000) await page.locator('header [data-a="props"]').press("Enter");
      for (const key of ["timer", "run"]) {
        const button = page.locator('.props [data-a="' + key + '"]');
        await button.waitFor({ state: "visible" });
        assert.ok(await button.evaluate((el) => el.offsetWidth < el.closest(".fields").clientWidth));
      }
      if (width <= 1000) {
        await capture(page, "sop-properties-" + width + "-" + theme);
        await page.locator('header [data-a="props"]').press("Enter");
      }
    }
  }
});
