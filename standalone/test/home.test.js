import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { start, launch, signup, synced, credentials } from "./support.js";

for (const personal of [false, true])
  test(
    "Home summary, return and local landing on " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1280, height: 900 },
        colorScheme: personal ? "dark" : "light",
        timezoneId: personal ? "Pacific/Kiritimati" : "America/Los_Angeles",
      });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      t.after(() => assert.deepEqual(errors, []));
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, host.url);
      const click = (a) =>
        page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .click();
      await page.evaluate(() => go("mine"));
      await page
        .getByRole("button", { name: "Home", exact: true })
        .press("Enter");
      await page.getByText("No recent changes.").waitFor();
      assert.ok(
        await page.getByText("No work needs attention right now.").count(),
      );
      await page.evaluate(() => {
        db.projects.push("Second");
        const day = (n) => {
          const d = new Date();
          d.setDate(d.getDate() + n);
          return homeDate(d);
        };
        for (const [i, fields] of [
          { date: day(-1), block: "Missing key" },
          { date: day(0), p: 1 },
          { date: day(-2), s: 3, checks: [] },
          { s: 2, reviewer: me, checks: [] },
          { date: day(8) },
          { date: day(7) },
          { bin: "archive" },
          { block: "Waiting" },
          { s: 1 },
          {},
        ].entries()) {
          db.tasks.push({
            id: i + 1,
            title: "Task " + (i + 1),
            desc: "",
            owner: me,
            reviewer: -1,
            p: 0,
            type: 0,
            minutes: 0,
            bin: "",
            s: 0,
            checks: [["Next action", false]],
            date: "",
            events: [],
            output: "",
            ...fields,
          });
        }
        db.pins = [{ id: 10, p: 0 }];
        commit();
      });
      await synced(page);
      await page.reload();
      await page.waitForSelector("header");
      await page.evaluate(() => go("mine", 3));
      await page.waitForSelector("vk-home-activity button");
      const rows = page.locator(
        "section:not(:has(vk-home-activity)) > button.item",
      );
      assert.deepEqual(
        await rows.evaluateAll((nodes) => nodes.map((n) => n.dataset.a).sort()),
        [1, 10, 2, 4, 6, 8, 9].map((n) => "open:" + n).sort(),
      );
      assert.match(await rows.first().innerText(), /Missing key/);
      const today = page.locator('section > [data-a="open:2"]');
      assert.match(await today.innerText(), /Second/);
      assert.match(await today.innerText(), /Today/);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.evaluate(
        await readFile("node_modules/axe-core/axe.min.js", "utf8"),
      );
      assert.deepEqual(
        await page.evaluate(async () =>
          (
            await axe.run(document, {
              runOnly: {
                type: "tag",
                values: [
                  "wcag2a",
                  "wcag2aa",
                  "wcag21a",
                  "wcag21aa",
                  "wcag22aa",
                ],
              },
            })
          ).violations.map((v) => v.id),
        ),
        [],
      );
      if (process.env.HOME_SHOTS) {
        await mkdir(process.env.HOME_SHOTS, { recursive: true });
        await page.screenshot({
          path:
            process.env.HOME_SHOTS +
            "/" +
            (personal ? "phone" : "desktop") +
            ".png",
          fullPage: true,
        });
      }
      await page.locator('section > [data-a="open:9"]').press("Enter");
      await page.locator(".check-line input").first().press("Space");
      await synced(page);
      await click("complete");
      await synced(page);
      assert.equal(
        await page.evaluate(() => db.tasks.find((t) => t.id === 9).s),
        3,
      );
      await click("back");
      assert.equal(
        await page.locator('section > [data-a="open:9"]').count(),
        0,
      );
      await today.press("Enter");
      await click("back");
      assert.equal(
        await page.evaluate(() => document.activeElement.dataset.a),
        "open:2",
      );
      await page.evaluate(() => {
        db.tasks.find((t) => t.id === 8).block = "";
        commit();
      });
      await synced(page);
      assert.equal(
        await page.locator('section > [data-a="open:8"]').count(),
        0,
      );
      await page.selectOption('[data-change="landing"]', "home");
      await page.evaluate(() => {
        go("project");
        db.tasks.find((t) => t.id === 9).title = "New title";
        commit();
      });
      await synced(page);
      await page.reload();
      await page.waitForSelector(".project-title");
      await page.goto(host.url + (personal ? "/?personal" : "/"));
      await page.waitForSelector("vk-home-activity button");
      assert.match(
        await page.locator("vk-home-activity").innerText(),
        /new since/,
      );
      await page.locator("vk-home-activity button").first().press("Enter");
      await click("back");
      await page.waitForSelector("vk-home-activity button:focus");
      await page.selectOption('[data-change="landing"]', "last");
      await page.evaluate(() => switchProject(1));
      await page.reload();
      await page.waitForSelector("header");
      assert.equal(await page.evaluate(() => p), 1);
    },
  );

test("A late Home response cannot overwrite a new visit or outlive membership", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage(),
    member = await browser.newPage();
  member.setDefaultTimeout(8000);
  await signup(owner, host.url);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Member" })).code,
  );
  await member.goto(host.url);
  await member.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    ...credentials,
    name: "Member",
    username: "member",
    confirm: credentials.password,
    code,
  }))
    await member.fill("[name=" + key + "]", value);
  await member.click(".gate .primary");
  await member.click("text=I saved my key");
  await member.waitForSelector("header");
  await synced(member);
  const id = await member.evaluate(() => db.accounts[me].id);
  const pending = Promise.withResolvers(),
    release = Promise.withResolvers();
  await member.route(
    "**/api/activity",
    async (route) => {
      pending.resolve();
      await release.promise;
      await route.fulfill({
        json: { rows: [{ seq: 1000, task: 1, fields: [] }] },
      });
    },
    { times: 1 },
  );
  await member.evaluate(() => go("mine", 3));
  await pending.promise;
  await member.getByText("Loading changes…").waitFor();
  await member.evaluate(() => go("project"));
  const response = member.waitForResponse("**/api/activity");
  release.resolve();
  await response;
  await member.evaluate(() => go("mine", 3));
  await member.getByText("No recent changes.").waitFor();
  assert.equal(await member.evaluate(() => homePreference("seen")), null);
  await owner.evaluate((id) => api("remove", { id }), id);
  await member.waitForSelector(".gate [name=password]");
  assert.equal(await member.locator("vk-home-activity").count(), 0);
});

for (const personal of [true, false])
  test(
    "Home opens the next check, results and optional guide at " +
      (personal ? 320 : 1440),
    async (t) => {
      const host = await start(),
        browser = await launch();
      t.after(async () => {
        await browser.close();
        await host.close();
      });
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1440, height: 900 },
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(5000);
      if (personal) {
        await page.goto(host.url + "/?personal");
        await page.waitForSelector("header");
      } else await signup(page, host.url);
      const press = async (a) => {
        await page
          .locator('[data-a="' + a + '"]:visible')
          .first()
          .press("Enter");
        await synced(page);
      };
      const submit = async () => {
        await page.press(":is(.screen,.task-editor) .primary", "Enter");
        await synced(page);
      };
      await page.evaluate(() => go("library", 1));
      await press("newSop");
      await press("catalog");
      await press("starter:2");
      await submit();
      await press("startSop:3");
      await submit();
      await page.evaluate(() => go("mine", 3));
      await press("homeTask:1:Workflow");
      await page.waitForSelector(".workflow");
      await press("section:Plan");
      await press("taskSections");
      await press("section:Goals");
      for (const [kind, title] of [
        ["create", "Publish schedule"],
        ["add", "Confirm dates"],
      ]) {
        await page
          .locator('[data-a^="goal:' + kind + '"]')
          .first()
          .press("Enter");
        await page.fill(".task-editor [name=title]", title);
        await submit();
      }
      await press("back");
      assert.match(
        await page.innerText("body"),
        /Check needed · Confirm dates/,
      );
      await press("homeTask:1:Goals");
      await page.waitForSelector(".goal-check");
      await press("back");
      await page.evaluate(() => {
        db.projectInfo = [
          {
            manager: -1,
            landing: 0,
            guide: "Compare with the printed calendar.",
          },
        ];
        db.tasks[0].requirements = [{ title: "Calendar", version: null }];
        render();
      });
      await page
        .locator("details.project-guide > summary")
        .first()
        .press("Enter");
      await page
        .locator("details.project-guide details summary")
        .press("Enter");
      assert.match(
        await page.innerText("body"),
        /Compare with the printed calendar/,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (process.env.NEXT_DIR) {
        await mkdir(process.env.NEXT_DIR, { recursive: true });
        await page.screenshot({
          path:
            process.env.NEXT_DIR + "/" + (personal ? "320" : "1440") + ".png",
          fullPage: true,
        });
      }
      await press("homeTask:1:Results");
      assert.match(await page.innerText("body"), /Calendar/);
      await press("back");
      await page
        .locator("details.project-guide > summary")
        .first()
        .press("Enter");
      await press("homePlaybooks");
      await page.waitForSelector("[data-a=newSop]");
    },
  );

for (const personal of [true, false])
  test(
    "Refresh keeps the current page and tab on a " +
      (personal ? "personal" : "shared") +
      " board",
    async (t) => {
      const server = await start();
      t.after(() => server.close());
      const browser = await launch();
      t.after(() => browser.close());
      const context = await browser.newContext();
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const url = server.url + (personal ? "/?personal" : "/");
      if (personal) {
        await page.goto(url);
        await page.waitForSelector("header");
        await synced(page);
      } else await signup(page, server.url);
      for (const [name, tab] of [
        ["library", 3],
        ["settings", 7],
        ["mine", 3],
        ["inbox", 1],
        ["reports", 2],
      ]) {
        await page.click('[data-a="go:' + name + '"]');
        await page.click('[data-a="tab:' + tab + '"]');
        await page.reload();
        await page.waitForSelector("header");
        assert.deepEqual(await page.evaluate(() => [page, view]), [name, tab]);
      }
      const other = await page.context().newPage();
      await other.goto(url);
      await other.waitForSelector("header");
      assert.equal(await other.evaluate(() => page), "project");
      await other.close();
      await page.click('[data-a="pr:0"]');
      await page.waitForSelector(".project-title");
      await page.keyboard.press("n");
      await page.fill(".screen [name=title]", "Refresh test");
      await page.click(".screen button.primary");
      await synced(page);
      await page.click('[data-a="section:History"]');
      await page.reload();
      await page.waitForSelector(".detail");
      assert.deepEqual(await page.evaluate(() => [task().title, taskSection]), [
        "Refresh test",
        "History",
      ]);
      await page.click('[data-a="back"]');
      assert.equal(await page.evaluate(() => page), "project");
    },
  );

test("Home hides empty queues and shows the owner, both helper routes and a direct proof action", async (t) => {
  const host = await start({
    VERITAS_MODEL_URL: "http://127.0.0.1:1",
    VERITAS_HARNESS_URL: "http://127.0.0.1:1",
  });
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await signup(page, host.url);
  const groups = () => page.locator("section > h2").allTextContents().then(names =>
    names.filter(name => /^(Needs attention|Upcoming|Pinned|In progress|Ready to start)\b/.test(name)));
  await page.evaluate(() => go("mine", 3));
  await page.getByText(/No work needs attention/).waitFor();
  assert.deepEqual(await groups(), []);
  await page.evaluate(() => {
    db.tasks = [null, ...session.engines].map((agent, i) => ({
      id: i + 1, title: "Release check " + i, p: 0, s: 0, owner: me, reviewer: -1,
      type: 0, minutes: 0, date: "", bin: "", events: [],
      executor: agent,
      checks: [["Finished", true], agent ? ["Check rollout", false, agent] : ["Check rollout", false]],
    }));
    commit();
  });
  await synced(page);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(index => {
      db.tasks[index].gate = { proof: 3, approval: false };
      commit();
    }, i);
    await synced(page);
  }
  await page.reload();
  await page.waitForSelector("header");
  await page.evaluate(() => go("mine", 3));
  assert.deepEqual(await groups(), ["Ready to start 3"]);
  for (const [index, agent] of [null, "Veritas", "My harness"].entries()) {
    const id = index + 1;
    const row = await page.locator('[data-a="open:' + id + '"].item:not([data-seq])').innerText();
    assert.match(row, /Sam Lee/);
    assert.match(row, /Check rollout/);
    assert.doesNotMatch(row, /Finished/);
    assert.match(row, /Check needed · Add a goal and checks/);
    if (agent) {
      assert.ok(row.includes("Assigned agent · " + agent));
      assert.ok(row.includes("Step · " + agent));
    } else assert.doesNotMatch(row, /Assigned agent|Step ·/);
    await page.locator('[data-a="homeTask:' + id + ':Goals"]').press("Enter");
    assert.equal(await page.evaluate(() => task().id), id);
    await page.locator('[data-a="goal:create"]').first().waitFor();
    await page.locator('[data-a=back]').first().press("Enter");
  }
});

test("Home keeps account visit markers and local deadlines independent across midnight", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const owner = await browser.newPage({ timezoneId: "America/Los_Angeles" });
  const member = await browser.newPage({ timezoneId: "Pacific/Kiritimati" });
  await signup(owner, host.url);
  const code = await owner.evaluate(
    async () => (await api("invite", { label: "Launch" })).code,
  );
  member.setDefaultTimeout(6000);
  await member.goto(host.url);
  await member.click("[data-mode=join]");
  for (const [key, value] of Object.entries({
    ...credentials,
    name: "Morgan",
    username: "morgan",
    confirm: credentials.password,
    code,
  }))
    await member.fill("[name=" + key + "]", value);
  await member.click(".gate .primary");
  await member.click("text=I saved my key");
  await member.waitForSelector("header");
  await owner.reload();
  await owner.waitForSelector("header");
  await owner.evaluate(() => {
    db.tasks = [1, 2, 3].map((id) => ({
      id,
      title: "Release gate " + id,
      p: 0,
      s: id === 3 ? 2 : 0,
      owner: me,
      reviewer: id === 3 ? 1 : -1,
      type: 0,
      minutes: 0,
      date: id === 1 ? "2026-12-23" : "",
      bin: "",
      events: [],
      checks: id === 3 ? [] : [["Check version", false]],
    }));
    db.pins = [{ p: 0, id: 2 }];
    commit();
  });
  await synced(owner);
  await member.reload();
  await member.waitForSelector("header");
  const visit = async (page, time) => {
    await page.clock.setFixedTime(new Date(time));
    await page.evaluate(() => go("mine", 3));
    await page.waitForSelector("vk-home-activity button");
    return page.evaluate(() => [
      homeKey("seen"),
      Number(homePreference("seen")),
    ]);
  };
  const row = (page, id) =>
    page.locator('section > [data-a="open:' + id + '"].item');
  const before = "2026-12-24T07:59:59Z",
    after = "2026-12-24T08:00:01Z";
  const [key, seq] = await visit(owner, before);
  assert.ok(seq > 0);
  assert.match(await row(owner, 1).innerText(), /Today/);
  assert.equal(await member.evaluate(() => homePreference("seen")), null);
  const [other, old] = await visit(member, before);
  assert.notEqual(key, other);
  assert.equal(seq, old);
  assert.match(await row(member, 1).innerText(), /Overdue/);
  assert.match(await row(member, 3).innerText(), /Needs your review/);
  for (const id of [1, 2, 3]) {
    const next = await owner.evaluate(
      (id) => nextAction(db.tasks.find((t) => t.id === id)),
      id,
    );
    assert.equal(await row(owner, id).locator(".muted").innerText(), next);
  }
  for (const page of [owner, member]) await page.evaluate(() => go("project"));
  await owner.evaluate(() => {
    db.tasks[0].title = "Package ready";
    commit();
  });
  await synced(owner);
  const [, newer] = await visit(owner, after);
  assert.ok(newer > seq);
  assert.match(await row(owner, 1).innerText(), /Overdue/);
  assert.equal(
    await member.evaluate(() => Number(homePreference("seen"))),
    old,
  );
  await member.reload();
  await member.waitForSelector("header");
  assert.deepEqual(await visit(member, after), [other, newer]);
  assert.match(await member.innerText("vk-home-activity"), /1 new since/);
});

test("Empty workspaces keep different launch destinations with slow Home activity", async (t) => {
  const browser = await launch();
  t.after(() => browser.close());

  const hosts = [];
  for (const startAt of ["home", "last"]) {
    const host = await start();
    const page = await browser.newPage();
    t.after(() => host.close());
    hosts.push({host, page});
    await signup(page, host.url);
    await page.evaluate(() => {
      db.projects.push("Launch");
      commit();
    });
    await synced(page);
    await page.evaluate(() => switchProject(1));
    await page.evaluate(() => go("mine", 3));
    await page.selectOption('[data-change="landing"]', startAt);
    await page.getByText("No recent changes.").waitFor();
  }
  for (const [index, {host,page}] of hosts.entries()) {
    const release = Promise.withResolvers();
    await page.route(
      host.url + "/api/activity",
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await page.goto(host.url + "/");
      await page.waitForSelector("header");
      if (index === 1) {
        await page.waitForSelector(".project-title");
        assert.equal(await page.evaluate(() => p), 1);
        await page.evaluate(() => go("mine", 3));
      }
      await page.getByText("Loading changes…").waitFor();
      await page.getByText(/No work needs attention/).waitFor();
      assert.equal(
        await page.inputValue('[data-change="landing"]'),
        index ? "last" : "home",
      );
    } finally {
      release.resolve();
    }
    await page.getByText("No recent changes.").waitFor();
    assert.equal(await page.evaluate(() => homePreference("seen")), null);
  }
});

test("Mac startup choices survive stale local storage without changing the board", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("main header");
  await synced(page);
  const result = await page.evaluate(async () => {
    const keys = ["start", "project"].map((key) => homeKey(key));
    const before = (await browserBoard.api("state")).revision;
    localStorage.setItem(keys[0], "last");
    browserBoard.launch = await browserBoard.launchPreferences(keys);
    const legacy = homePreference("start");
    homePreference("start", "home");
    homePreference("project", 2);
    await browserBoard.launch.pending;
    browserBoard.launch = await browserBoard.launchPreferences(keys);
    const other = await browserBoard.launchPreferences(["another.workspace.start"]);
    return [
      legacy,
      localStorage.getItem(keys[0]),
      homePreference("start"),
      homePreference("project"),
      other.values.get("another.workspace.start") === undefined,
      (await browserBoard.api("state")).revision === before,
    ];
  });
  assert.deepEqual(result, ["last", "last", "home", "2", true, true]);
});
