import { browserFor } from "./browser-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { start, signup, synced, credentials, watchPage, openBoard } from "./support.js";

// The server timestamps timer events. Keep both ends of the live hour
// in today's report, even when running near local midnight.
const daytime =
  new Date().getUTCHours() < 12 ? "Asia/Tokyo" : "America/Los_Angeles";
for (const { personal, midnight } of [
  { personal: false },
  { personal: true },
  { personal: true, midnight: true },
])
  test(
    "Reports drill-down, timer history and return on " +
      (personal ? "personal" : "workspace") +
      (midnight ? " across midnight" : ""),
    async (t) => {
      const host = await start();
      t.after(() => host.close());
      const browser = await browserFor(t);
      const page = await browser.newPage({
        viewport: { width: personal ? 320 : 1440, height: 900 },
        timezoneId: midnight ? "America/Los_Angeles" : daytime,
        colorScheme: personal ? "dark" : "light",
      });
      page.setDefaultTimeout(5000);
      watchPage(t, page);
      await openBoard(page, host.url, personal);
      if (midnight) {
        // Only the last 15 minutes of this hour fall on the selected day.
        const instant = await page.evaluate(() =>
          Date.parse(reportMath.localDate(new Date()) + "T00:15:00"),
        );
        await page.clock.setFixedTime(new Date(instant));
      }
      await page.evaluate(() => {
        db.tasks = [1, 2, 3].map((id) => ({
          id,
          title: "Review issue " + id,
          p: 0,
          s: 1,
          owner: id === 3 ? -1 : 0,
          reviewer: -1,
          type: 0,
          minutes: 0,
          date: "",
          bin: "",
          events: [],
          checks:
            id === 2
              ? [
                  ["First", false],
                  ["Second", false],
                ]
              : [],
          block: id === 2 ? "Blocked" : "",
          started: id === 1 ? Date.now() - 3600000 : null,
        }));
        commit();
      });
      await synced(page);
      await page.evaluate(() => {
        stopTimer(db.tasks[0]);
        db.tasks[0].s = 3;
        commit();
        go("mine");
      });
      await synced(page);
      if (!personal)
        assert.equal(
          await page.locator('aside [data-a="go:reports"]').innerText(),
          "Reports",
        );
      assert.equal(
        await page.locator("[data-a=myReports]").innerText(),
        "My trends",
      );
      await page.locator("[data-a=myReports]").press("Enter");
      const panel = page.locator("vk-trends");
      await panel.locator("table").waitFor();
      const owner = panel.locator("[name=owner]"),
        metric = panel.locator("[name=metric]");
      assert.equal(await owner.inputValue(), "0");
      await panel.getByText("1 open task", { exact: true }).waitFor();
      await panel.getByText("2 unfinished checks", { exact: true }).waitFor();
      if(!midnight){
        await panel.getByText('Prepare a project update').click();
        const report=panel.locator('[data-summary]');
        await report.getByText(/Costs unknown/).waitFor();
        assert.ok(await report.locator('button').count()>0);
        const summary = panel.getByLabel('Summary and decisions needed');
        const readers = panel.getByLabel('Audience');
        await summary.fill('Internal budget review');
        await readers.selectOption({label:'Leadership'});
        assert.equal(await summary.inputValue(), '');
        await summary.fill('Leadership forecast');
        await readers.selectOption({label:'External readers'});
        assert.equal(await summary.inputValue(), '');
        await summary.fill('Review <draft> & confirm');
        await report.getByText(/Totals only/).waitFor();
        assert.ok(!await report.locator('button').count());
        await panel.getByRole('button',{name:'Refresh',exact:true}).click();
        await panel.getByText('Prepare a project update').click();
        assert.equal(await panel.getByLabel('Summary and decisions needed').inputValue(),'Review <draft> & confirm');
        assert.equal(await panel.getByLabel('Audience').inputValue(),'External readers');
        if (!personal) {
          await page.evaluate(() => {
            const original = api;
            api = async (...args) => {
              const state = await original(...args);
              if (args[0] !== 'state') return state;
              return { ...state, revision: state.revision + 1 };
            };
            window.restoreReportState = () => { api = original; };
          });
          await panel.getByText('Download report').click();
          await panel.getByText(/Refresh the report before exporting/).waitFor();
          assert.equal(await report.innerText(), '');
          assert.equal(await summary.inputValue(),'Review <draft> & confirm');
          await page.evaluate(() => { window.restoreReportState(); delete window.restoreReportState; });
        }
        const download=page.waitForEvent('download');
        await panel.getByText('Download report').click();
        const {readFile}=await import('node:fs/promises');
        const html=await readFile(await (await download).path(),'utf8');
        const offline = await browser.newPage({viewport:{width:320,height:720}});
        await offline.context().setOffline(true);
        await offline.setContent(html);
        assert.equal(await offline.getByRole('heading',{level:1}).count(),1);
        assert.equal(await offline.getByRole('heading',{level:3}).count(),4);
        assert.ok(await offline.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.match(await offline.innerText('main'),/Costs unknown/);
        await offline.close();
        await panel.getByText('Clear summary').click();
        assert.equal(await panel.getByLabel('Summary and decisions needed').inputValue(),'');
        assert.doesNotMatch(html,/Review issue|My project|<draft>|data-a=|Internal budget|Leadership forecast/);
        await readers.selectOption({label:'Project owners'});
        assert.equal(await summary.inputValue(), 'Internal budget review');
        await readers.selectOption({label:'Leadership'});
        assert.equal(await summary.inputValue(), 'Leadership forecast');
        await readers.selectOption({label:'External readers'});
        assert.equal(await summary.inputValue(), '');
        assert.match(html,/Review &lt;draft&gt; &amp; confirm/);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await panel.getByText('Prepare a project update').click();
      }
      const inputs = panel.locator("input");
      const end = await inputs.last().inputValue();
      await panel.getByText("1 blocked task", { exact: true }).waitFor();
      await panel.getByText("Throughput · 1 task", { exact: true }).waitFor();
      await panel
        .getByText(
          /Open includes all unfinished board tasks.*Blocked counts.*Checks count/,
        )
        .waitFor();
      await panel.getByText(/latest recorded completion date/).waitFor();
      const dates = Array.from({ length: 7 }, (_, i) =>
        new Date(Date.parse(end) - (6 - i) * 86400000)
          .toISOString()
          .slice(0, 10),
      );
      assert.equal(await inputs.first().inputValue(), dates[0]);
      const zone = midnight ? "America/Los_Angeles" : daytime;
      await panel
        .getByText(dates[0] + " through " + end + " · " + zone)
        .waitFor();
      const daily = () =>
        panel
          .locator("tbody tr")
          .evaluateAll((rows) =>
            rows.map((row) => [
              row.querySelector("th").innerText,
              row.querySelector("td").innerText.trim(),
              row.querySelector('td span[aria-hidden="true"]').style.width,
            ]),
          );
      assert.deepEqual(
        await daily(),
        dates.map((date) => [
          date,
          date === end ? "1 task" : "0 tasks",
          date === end ? "100%" : "0%",
        ]),
      );
      if (midnight) {
        await metric.selectOption("logged");
        await panel.getByText("Logged hours · 1 h", { exact: true }).waitFor();
        await panel
          .getByText(/Logged hours merge overlaps per owner/)
          .waitFor();
        assert.deepEqual(
          await daily(),
          dates.map((date, i) => [
            date,
            ["0.75 h", "0.25 h"][i - 5] ?? "0 h",
            ["100%", "33.3333%"][i - 5] ?? "0%",
          ]),
        );
        await metric.selectOption("done");
        await panel.getByText("Throughput · 1 task", { exact: true }).waitFor();
      }
      await inputs.first().fill(end);
      await panel
        .locator("tbody")
        .getByText("1 task", { exact: true })
        .waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 1);
      await panel.locator("tbody button").press("Enter");
      await panel.locator("[data-detail] button").press("Enter");
      await page.locator("button.back").click();
      await panel.locator("table").waitFor();
      assert.equal(await inputs.first().inputValue(), end);
      await metric.selectOption("logged");
      await panel
        .locator("tbody")
        .getByText(midnight ? /^0\.25 h$/ : /^1(\.00\d)? h$/)
        .waitFor();
      await metric.selectOption("elapsed");
      await panel.locator("h2").filter({ hasText: "Elapsed hours" }).waitFor();
      await owner.selectOption("-1");
      await panel.locator("tbody").getByText("0 h").waitFor();
      await owner.selectOption("all");
      await panel.getByText("2 open tasks", { exact: true }).waitFor();
      if (process.env.TRENDS_DIR && !midnight) {
        await mkdir(process.env.TRENDS_DIR, { recursive: true });
        await page.screenshot({
          path: join(
            process.env.TRENDS_DIR,
            personal ? "phone.png" : "desktop.png",
          ),
          fullPage: true,
        });
      }
    },
  );

test("Legacy report paths and Home open the same scoped trends on personal and shared boards", async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await browserFor(t);
  for (const personal of [false, true]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    if (personal) await page.goto(host.url + "/?personal");
    else await signup(page, host.url);
    await page.waitForSelector("header");
    await synced(page);
    const filters = async () => {
      await page.locator("vk-trends table").waitFor();
      return page.locator(".content select, .content input").evaluateAll(nodes =>
        nodes.map(node => [node.name, node.value]));
    };
    await page.click('[data-a="go:mine"]');
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.click("[data-a=myReports]");
    const initial = await filters();
    assert.ok(initial.some(([name, value]) => name === "owner" && value === "0"));
    const personalRoot = process.env.VERITAS_TEST_NATIVE ? "/personal/?personal" : "/?personal";
    const root = host.url + (personal ? personalRoot : "/");
    for (const path of ["/reports", "/reports/"]) {
      await page.goto(host.url + path + (personal ? "?personal&" : "?") + "ignored=yes");
      assert.deepEqual(await filters(), initial);
      assert.equal(page.url(), root + "#reports/trends");
      await page.reload();
      await page.locator("vk-trends table").waitFor();
    }
    await page.goto(root);
    await page.waitForSelector("header");
    const tabs = {
      activity: "Activity", backlog: "Backlog", archive: "Archive",
      templates: "Tasks", workflows: "SOPs", time: "Time", decisions: "Decisions",
    };
    const addresses = {
      activity: "inbox/activity", backlog: "project/1/backlog", archive: "project/1/archive",
      templates: "library", workflows: "library/sops", time: "reports/time", decisions: "reports/decisions",
    };
    const retired = {
      operations: "Operations", evidence: "Evidence", drift: "Drift Monitor",
      scoring: "Scoring", policies: "Policies",
    };
    for (const path of Object.keys({ ...tabs, ...retired })) {
      for (const slash of ["", "/"]) {
        await page.goto(host.url + "/" + path + slash + (personal ? "?personal&" : "?") + "ignored=yes");
        if (tabs[path]) {
          await page.locator(".tabs .chosen").filter({ hasText: tabs[path] }).waitFor();
        } else {
          await page.getByRole("heading", { name: retired[path], exact: true }).waitFor();
          await page.getByText(/Keep the original workspace/).waitFor();
          await page.getByRole("button", { name: "Return to workspace" }).click();
        }
        const [base, address] = page.url().split("#");
        assert.equal(base, root, path);
        if (tabs[path]) assert.equal(address, addresses[path], path);
      }
    }
    for (const action of ["", "/edit", "/duplicate"]) {
      for (const slash of ["", "/"]) {
        const url = host.url + "/workflows/Launch_7-preview" + action + slash;
        await page.goto(url + (personal ? "?personal&" : "?") + "ignored=yes");
        await page.getByRole("heading", { name: "6.4 workflow" }).waitFor();
        assert.equal(page.url().split("#")[0], root);
        await page.getByRole("button", { name: "View SOPs" }).click();
        await page.locator(".tabs .chosen").filter({ hasText: "SOPs" }).waitFor();
      }
    }
    await page.close();
  }
  for (const path of ["-bad", "one/run", "one/edit/more", "one%2Fedit"]) {
    const response = await fetch(host.url + "/workflows/" + path, { redirect: "manual" });
    assert.equal(response.status, 404, path);
  }
  const signedOut = await browser.newPage();
  signedOut.setDefaultTimeout(5000);
  await signedOut.goto(host.url + "/activity");
  await signedOut.waitForSelector(".gate");
  assert.equal(await signedOut.locator(".tabs").count(), 0);
  await signedOut.fill("[name=username]", credentials.username);
  await signedOut.fill("[name=password]", credentials.password);
  await signedOut.click(".gate .primary");
  await signedOut.locator(".tabs .chosen").filter({ hasText: "Activity" }).waitFor();
  assert.equal(signedOut.url(), host.url + "/#inbox/activity");
});
