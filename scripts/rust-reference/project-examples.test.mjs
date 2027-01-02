import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { createRunner } from "../../standalone/demo-runner.js";
import { save } from "../../standalone/demo-studio.js";
import { workspace } from "../../standalone/demo-workspace.js";
import { client } from "../../standalone/test/round-client.js";
import { credentials, launch, start } from "../../standalone/test/support.js";

const projectGuide = new URL("../../docs/v7/PROJECT-GUIDES.md", import.meta.url);
const examples = new URL("../../docs/v7/examples/", import.meta.url);
const launchPlan = new URL("launch-demo.json", examples);

function sample(markdown, firstLine) {
  const blocks = [...markdown.matchAll(/^```text\n([\s\S]*?)^```$/gm)];
  const matches = blocks.filter(([, body]) => body.startsWith(firstLine + "\n"));
  assert.equal(matches.length, 1);
  return matches[0][1];
}

function requireNative() {
  assert.ok(process.env.VERITAS_TEST_NATIVE && isAbsolute(process.env.VERITAS_TEST_NATIVE),
    "Set VERITAS_TEST_NATIVE to the absolute local vk executable.");
}

async function personalPage(t) {
  requireNative();
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1180, height: 820 } });
  page.setDefaultTimeout(6000);
  await page.route("**/*", (route) => new URL(route.request().url()).origin === host.url
    ? route.continue()
    : route.abort());
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await page.context().setOffline(true);
  return page;
}

test("published renewal source supports a private guide and an explicit source update", async (t) => {
  const page = await personalPage(t);
  const renewals = sample(await readFile(projectGuide, "utf8"), "# Annual renewals");
  await page.evaluate(() => projectInventory.open());
  const before = await page.evaluate(() => JSON.stringify(db));
  await page.locator("[name=audience]").fill("Finance renewal reviewer");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const upload = (body) => page.locator(".screen input[type=file]").first().setInputFiles({
    name: "renewals.md", mimeType: "text/markdown", buffer: Buffer.from(body),
  });
  const review = async (body) => {
    await upload(body);
    await button("Review sources").click();
    await page.locator("[data-inventory] select").selectOption({ label: "Procedure" });
  };
  const download = async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), button("Download private draft").click()]);
    return JSON.parse(await readFile(await file.path(), "utf8"));
  };

  await review(renewals);
  await button("Prepare draft").click();
  const original = await download();
  assert.deepEqual(original.sections.filter((row) => row.title === "Owner" && !row.gap)
    .map(({ source, body }) => ({ source, body })), [
    { source: "renewals.md · L2", body: "Finance" },
  ]);
  const term = original.sections.findIndex((row) => row.body === "Annual = 12 months");
  assert.ok(term >= 0);
  const approved = page.locator("[data-draft] textarea").nth(term);
  assert.equal(await approved.inputValue(), "Annual = 12 months");
  await approved.fill("Annual = 12 months. Check the issue date.");
  const saved = await download();
  await button("Discard draft").click();
  await review(renewals.replace("12 months", "24 months"));
  await page.locator("[data-compare]").setInputFiles({
    name: "guide-draft.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)),
  });
  const update = button("Use source update");
  await update.click();
  const revised = await download();
  assert.ok(revised.sections.some((row) => row.body === "Annual = 24 months. Check the issue date."));
  assert.equal(await page.evaluate(() => JSON.stringify(db)), before);
});

test("published rate comparison uses the selected fictional claims offline", async (t) => {
  const page = await personalPage(t);
  const rates = sample(await readFile(projectGuide, "utf8"), "Origin: Approved price sheet");
  await page.evaluate(() => projectInventory.open(true));
  await page.locator(".screen input[type=file]").first().setInputFiles({
    name: "rates.md", mimeType: "text/markdown", buffer: Buffer.from(rates),
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Review sources").click();
  await page.getByText("Compare options", { exact: true }).press("Enter");
  await page.getByLabel("Question").fill("Which payment schedule is lower?");
  await page.getByLabel("Scope").fill("US workspace price");
  await page.getByLabel("Review by").fill("2099-04-30");
  await page.getByLabel("Options, including").fill("Monthly\nAnnual");
  await page.getByLabel("Criteria, one").fill("Cost");
  await button("Compare selected records").click();
  const readout = page.locator("[data-inventory] .delivery-copy:visible");
  await readout.filter({ hasText: "$30 per workspace each month" }).first().waitFor();
  await readout.filter({ hasText: "$300 per workspace each year" }).first().waitFor();
  await page.getByText("Review changes later", { exact: true }).press("Enter");
  const [file] = await Promise.all([page.waitForEvent("download"), button("Save comparison record").click()]);
  const report = await readFile(await file.path(), "utf8");
  assert.doesNotMatch(report, /\$30|\$300|rates\.md/);
});

test("published launch plan stops at a changed title and records the corrected rehearsal", async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const output = await mkdtemp(join(tmpdir(), "vk-project-example-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const plan = JSON.parse(await readFile(launchPlan, "utf8"));
  let title = "Launch dates";
  const runner = createRunner(browser, () => workspace({ title }));
  await assert.rejects(runner.rehearse(plan, { timeout: 2000 }), /Step 2/);
  title = "Launch schedule";
  const reviewed = await runner.rehearse(plan, { timeout: 2000 });
  assert.equal(reviewed.steps, 3);
  const take = await runner.record(plan);
  assert.equal(take.chapters.length, 3);
  assert.ok(take.video.length > 0);
  const directory = await save({ ...take, plan }, output,
    plan.steps.map(({ control, expected }, index) => ({
      index, title: control, action: control, outcome: expected, note: "", alt: "",
    })));
  assert.match(await readFile(join(directory, "guide.html"), "utf8"), /Add subtask/);
  assert.equal((await readFile(join(directory, "captions.vtt"), "utf8")).match(/-->/g).length, 3);
});

test("published local reviewer files submit exactly once after a restart", async (t) => {
  requireNative();
  const directory = await mkdtemp(join(tmpdir(), "vk-example-reviewer-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const rosterPath = join(directory, "reviewers.json");
  const answerPath = join(directory, "answer.json");
  const host = await start({ VERITAS_REVIEWERS: rosterPath });
  t.after(() => host.close());
  const author = client(host);
  const reviewer = client(host);
  await author("setup", credentials);
  const { code } = await author("invite", { label: "Example reviewer" });
  await reviewer("join", { ...credentials, code, username: "example-review", name: "Example reviewer" });
  const before = await author("state");
  const task = {
    id: 1, p: 0, s: 1, owner: 0, reviewer: 1, type: 0, date: "", minutes: 0, bin: "",
    title: "Pricing", output: "10 monthly", checks: [["Currency", true]], events: [],
  };
  await author("save", {
    ...before, name: credentials.name,
    data: {
      ...before.prefs, projects: ["Trial"], types: ["Content"], tasks: [task], templates: [], messages: [],
    },
  });
  const { revision, workspace } = await reviewer("state");
  const readme = await readFile(new URL("README.md", examples), "utf8");
  const section = readme.split("### Connect a local reviewer")[1].split("\n### ")[0];
  const [roster, answer] = [...section.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => JSON.parse(match[1]));
  const secret = randomBytes(32).toString("hex");
  const entry = roster.reviewers[0];
  roster.workspace = workspace;
  entry.keyHash = createHash("sha256").update(secret).digest("hex");
  entry.expires = Date.now() + 60_000;
  entry.evidence = "Fictional reviewer file example";
  const saveRoster = () => writeFile(rosterPath, JSON.stringify(roster), { mode: 0o600 });
  const review = (command, body = {}) => reviewer("reviews", { workspace, apiVersion: 1, task: 1, command, ...body });
  await saveRoster();
  assert.ok((await review("read")).unverifiedReviewers.includes(entry.profile.id));
  entry.profile.qualified = true;
  await saveRoster();
  const invitation = {
    mode: "advice", revision, previous: null, question: "Is the currency clear?",
    deadline: Date.now() + 60_000, seats: [],
    panel: { ids: [entry.profile.id], minimum: 1, required: [entry.profile.id], diversity: "identity" },
  };
  const preview = await review("preview", invitation);
  const { id: round } = await review("open", { ...invitation, consent: preview.consent });
  function pull(...reply) {
    const python = spawnSync("python3", [
      "pull-review.py", new URL(host.url).port, workspace, "1", round, ...reply,
    ], { cwd: examples, input: secret + "\n", encoding: "utf8", timeout: 5000 });
    assert.equal(python.status, 0, python.stderr || python.error?.message);
    return JSON.parse(python.stdout);
  }
  const packet = pull();
  assert.equal(packet.question, invitation.question);
  assert.deepEqual(packet.checks.map((check) => check.key), [answer.body[0].check]);
  answer.attempt = packet.attempt;
  answer.revision = packet.revision;
  await writeFile(answerPath, JSON.stringify(answer), { mode: 0o600 });
  const receipt = pull("--reply", answerPath);
  await host.restart();
  assert.deepEqual(pull("--reply", answerPath), receipt);
  const recorded = await review("read");
  assert.equal(recorded.agentProgress.received, 1);
  assert.equal(recorded.agentReplies[entry.profile.id].body[0].observation, answer.body[0].observation);
});
