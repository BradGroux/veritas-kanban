import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { piProfile } from "../pi.js";
import { launch, start, signup } from "./support.js";

async function bundle(t, mode = "ok") {
  const dir = await mkdtemp(join(tmpdir(), "vk7-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, "cli.mjs");
  await writeFile(
    entry,
    `
 import assert from "node:assert/strict";
 import {readdirSync,readFileSync} from "node:fs";
 const mode=${JSON.stringify(mode)};
 assert.equal(process.env.HOME,process.env.TMPDIR);
 assert.equal(process.env.PI_OFFLINE,"1");
 assert.deepEqual(readdirSync("."),[]);
 assert.equal(process.env.VERITAS_HARNESS_TOKEN,undefined);
 if(process.argv[2]==="--version"){console.log(/^\\d/.test(mode)?mode:"1.8.0");process.exit()}
 assert.deepEqual(process.argv.slice(2),["--mode","rpc","--no-session","--offline","--no-tools","--no-extensions","--no-skills","--no-themes","--no-prompt-templates","--no-context-files","--no-mcp"]);
 if(mode==="timeout")await new Promise(()=>{setInterval(()=>{},100)});
 const requests=readFileSync(0,"utf8").trim().split("\\n").map(s=>JSON.parse(s));
 assert.deepEqual(requests.map(r=>r.type),["get_state","get_session_stats","get_available_models","abort"]);
 const model={id:mode==="rotate"?crypto.randomUUID():"offline-fixture",provider:"fixture"};
 const values=[{isStreaming:false,messageCount:0,pendingMessageCount:0,model},{toolCalls:0,totalMessages:0},{models:mode==="missing"?[]:[model]},{}];
 for(const [i,r] of requests.entries()){
  const row={type:"response",id:mode==="bad"?"wrong":r.id,command:r.type,data:values[i],success:true};
  console.log(JSON.stringify(row));
  if(mode==="duplicate")console.log(JSON.stringify(row));
 }
 `,
  );
  return entry;
}
test("Pi 1.8 isolated profile coalesces probes, checks model and rejects changed chunks", async (t) => {
  const entry = await bundle(t);
  const profile = piProfile(entry);
  const a = profile.check();
  assert.equal(profile.check(), a);
  assert.deepEqual(await a, {
    enabled: false,
    version: "1.8.0",
    executable: "found",
    model: "available",
    selection: ["fixture", "offline-fixture"],
    protocol: "compatible",
    policy: "probe-only",
  });
  await writeFile(join(entry, "..", "chunk.js"), "changed");
  assert.equal((await profile.check()).policy, "changed");
  assert.equal(
    (await piProfile("/missing-vk7-pi/cli.js").check()).executable,
    "missing",
  );
  assert.equal(
    (await piProfile(await bundle(t, "missing")).check()).model,
    "missing",
  );
});
test("Pi rejects mismatched responses, duplicate IDs, hangs and unqualified versions", async (t) => {
  for (const [mode, expected] of Object.entries({
    bad: "incompatible",
    duplicate: "incompatible",
    timeout: "timeout",
    "2.0.0": "unsupported",
    "1.12.1": "unsupported",
  })) {
    const result = await piProfile(
      await bundle(t, mode),
      mode === "timeout" ? 600 : 5000,
    ).check();
    assert.equal(result.protocol, expected);
    assert.equal(result.enabled, false);
  }
});
test("Pi readiness is owner initiated and preserves existing local routes", async (t) => {
  const host = await start({
    VERITAS_PI_CLI: await bundle(t, "missing"),
    VERITAS_HARNESS_TOKEN: "fixture-only",
    VERITAS_HARNESS_URL: "http://127.0.0.1:1/",
  });
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await signup(page, host.url);
  let probes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/pi/check")) probes++;
  });
  await page.evaluate(() => {
    go("settings");
    action("directory:agents");
  });
  assert.equal(probes, 0);
  const check = page.getByRole("button", { name: "Check Pi" });
  await check.press("Enter");
  await page.getByText(/No model in the temporary profile/).waitFor();
  await page.getByText(/usual Pi session/).waitFor();
  assert.equal(probes, 1);
  assert.deepEqual(
    await page.locator("[name=engine] option").allTextContents(),
    ["Board tools", "My harness"],
  );
  assert.equal(await page.inputValue("[name=engine]"), "");
  assert.equal(
    await page.evaluate(() =>
      api("pi/check", { path: "ignore" }).then(
        () => 0,
        (e) => e.status,
      ),
    ),
    400,
  );
  if (process.env.PI_DIR) {
    await mkdir(process.env.PI_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.PI_DIR, "readiness.png") });
  }
  await page.goto(host.url + "/?personal");
  await page.waitForSelector("header");
  await page.evaluate(() => {
    go("settings");
    action("directory:agents");
  });
  assert.equal(await check.count(), 0);
});

test("Pi cleans up private profiles after version and permission failures", async (t) => {
  const { readdir, realpath, stat } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(join(tmpdir(), "vk-pi-cleanup-")));
  const homes = join(root, "profiles");
  await mkdir(homes);
  const original = process.env.TMPDIR;
  t.after(async () => {
    if (original === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = original;
    await rm(root, { recursive: true, force: true });
  });
  process.env.TMPDIR = homes;
  const entry = join(root, "cli.mjs");
  const marker = join(root, "disallowed");
  for (const version of ["9.9.9", "1.10.0"]) {
    await writeFile(entry, `
      import assert from "node:assert/strict";
      import {writeFileSync} from "node:fs";
      assert.ok(process.cwd().startsWith(${JSON.stringify(homes)} + "/veritas-pi-"));
      assert.equal(process.permission.has("child"),false);
      assert.equal(process.permission.has("fs.write",${JSON.stringify(marker)}),false);
      writeFileSync("profile-check","private");
      if(process.argv[2] === "--version") {
        assert.throws(()=>writeFileSync(${JSON.stringify(marker)},"outside"),{code:"ERR_ACCESS_DENIED"});
        console.log("${version}");
      } else writeFileSync(${JSON.stringify(marker)},"outside");
    `);
    const result = await piProfile(entry).check();
    assert.equal(result.enabled, false);
    assert.equal(result.version,version);
    assert.equal(result.policy, "disabled");
    assert.equal(result.protocol, version === "9.9.9" ? "unsupported" : "incompatible");
    assert.deepEqual(await readdir(homes),[]);
    await assert.rejects(stat(marker),{code:"ENOENT"});
  }
});

test("Disabled Pi distinguishes missing executable, missing model and incompatible RPC without rerouting", async (t) => {
  const { createServer } = await import("node:http");
  const { synced } = await import("./support.js");
  const browser = await launch();
  t.after(() => browser.close());
  let calls = 0;
  const provider = createServer((req, res) => {
    calls++;
    res.writeHead(503).end();
  });
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => provider.close());
  const installedVersion = process.env.TEST_PI
    ? (await piProfile(process.env.TEST_PI).check()).version
    : null;
  if (process.env.TEST_PI) assert.ok(["1.10.0", "1.12.0"].includes(installedVersion));
  for (const [mode, expected] of [
    ["ok", ["Found", "1.8.0", "Compatible", "fixture / offline-fixture · Login unverified", "Offline checks only"]],
    ...(process.env.TEST_PI ? [["installed", ["Found", installedVersion, "Compatible", "No model in the temporary profile", "Offline checks only"]]] : []),
    ["absent", ["Pi not installed", "Not checked", "Not checked", "Not checked", "Disabled"]],
    ["missing", ["Found", "1.8.0", "Compatible", "No model in the temporary profile", "Offline checks only"]],
    ["bad", ["Found", "1.8.0", "Incompatible response", "Not checked", "Disabled"]],
  ]) {
    const entry = mode === "installed" ? process.env.TEST_PI : mode === "absent" ? "/missing-vk7-pi/cli.js" : await bundle(t, mode);
    const host = await start({
      VERITAS_PI_CLI: entry,
      VERITAS_HARNESS_URL: "http://127.0.0.1:" + provider.address().port,
    });
    t.after(() => host.close());
    const page = await browser.newPage();
    await signup(page, host.url);
    const open = () => page.evaluate(() => {
      go("settings");
      action("directory:agents");
    });
    await open();
    const engine = page.locator("[name=engine]");
    assert.equal(await engine.inputValue(), "");
    await engine.selectOption({ label: "My harness" });
    await page.click("[data-form=defaultAgent] button");
    await page.waitForFunction(() => db.defaultAgent === "My harness");
    await synced(page);
    await page.reload();
    await page.waitForSelector("header");
    await open();
    const panel = page.locator("vk-pi");
    assert.match(await panel.locator("h3").innerText(), /Disabled/);
    await panel.getByRole("button", { name: "Check Pi" }).click();
    await panel.locator("dl").waitFor();
    assert.deepEqual(await panel.locator("dt").allTextContents(), ["Executable", "Version", "RPC", "Model", "Policy"]);
    assert.deepEqual(await panel.locator("dd").allTextContents(), expected);
    assert.equal(await engine.inputValue(), "My harness");
    assert.deepEqual(await engine.locator("option").allTextContents(), ["Board tools", "My harness"]);
    assert.equal(calls, 0);
    await page.close();
  }
});

test("Pi rejects a different selected model even when both probes are ready", async (t) => {
  const profile = piProfile(await bundle(t, "rotate"));
  const first = await profile.check();
  assert.equal(first.model, "available");
  const next = await profile.check();
  assert.equal(next.policy, "changed");
  assert.equal(next.enabled, false);
  assert.equal(next.model, "unchecked");
  const old = piProfile(await bundle(t));
  assert.equal((await old.check()).version, "1.8.0");
  await assert.rejects(old.checkedEntry(), /Check Pi/);
});

for (const version of ["1.10.0", "1.12.0"]) {
  test(`Pi ${version} reviews require a checked, unchanged installation`, async (t) => {
    const current = await bundle(t, version);
    const installed = piProfile(current);
    await assert.rejects(installed.checkedEntry(), /Check Pi/);
    assert.equal((await installed.check()).version, version);
    const { realpath } = await import("node:fs/promises");
    assert.equal(await installed.checkedEntry(), await realpath(current));
    await writeFile(join(current, "..", "dependency.js"), "new chunk");
    await assert.rejects(installed.checkedEntry(), /Pi changed/);
  });
}
