// Coding work from Board Chat through review, with two members in one workspace.
// The Mac action and SDK are real. Its Codex program is a local fixture.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { joinAsEli, launch, signup, start, synced } from '../../standalone/test/support.js';
import { launcher } from '../../mac/runner/installed.mjs';

process.env.VERITAS_TEST_NATIVE ??= fileURLToPath(new URL('../../target/debug/vk', import.meta.url));
const vk = process.env.VERITAS_TEST_NATIVE;
const runner = new URL('../../mac/runner/', import.meta.url);
const original = 'module.exports = () => 0;\n';
const corrected = 'module.exports = () => 3;\n';

async function installAction(root) {
  const bin = join(root, 'bin');
  await mkdir(bin, { mode: 0o700 });
  const node = join(bin, 'node');
  const source = await realpath(process.execPath);
  await copyFile(source, node);
  await chmod(node, 0o700);
  const lib = resolve(dirname(source), '../lib');
  if ((await lstat(lib).catch(() => null))?.isDirectory()) await symlink(lib, join(root, 'lib'));
  const scripts = join(root, 'Library/Application Scripts/io.digitalmeld.veritas.mac');
  const install = join(scripts, 'runner.fixture');
  await mkdir(install, { mode: 0o700, recursive: true });
  for (const file of ['run.mjs', 'providers.mjs', 'checkout-tools.mjs', 'confine.mjs', 'fixture.mjs', 'package.json', 'package-lock.json'])
    await copyFile(new URL(file, runner), join(install, file));
  await cp(new URL('node_modules', runner), join(install, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  await writeFile(join(scripts, 'veritas-run'), launcher(node, 'runner.fixture', {}), { mode: 0o700 });
  await writeFile(join(bin, 'codex'), `#!${node}
const fs = require('node:fs');
const args = process.argv.slice(2);
const path = args[args.indexOf('--cd') + 1];
const input = fs.readFileSync(0, 'utf8');
const kind = /Fixture (pass|test-fail|provider-fail|outside|cancel)/.exec(input)[1];
fs.appendFileSync(${JSON.stringify(join(root, 'launches'))}, kind + '\\n');
console.log(JSON.stringify({ type: 'item.started', item: { id: 'fixture', type: 'agent_message', text: '' } }));
if (kind === 'cancel') setInterval(() => {}, 1000);
else if (kind === 'provider-fail') console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'private fixture error' } }));
else {
  fs.writeFileSync(path + '/price.cjs', kind === 'test-fail' ? 'module.exports = () => 2;\\n' : ${JSON.stringify(corrected)});
  if (kind === 'outside') fs.writeFileSync(path + '/other.cjs', 'unexpected');
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }));
}
`, { mode: 0o700 });
}

test('a member runs approved coding work from Board Chat through review', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-chat-coding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await installAction(root);
  const host = await start();
  t.after(() => host.close());
  const env = {
    HOME: root, PATH: '/usr/bin:/bin', PORT: new URL(host.url).port,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const repository = join(root, 'price-list');
  await mkdir(repository);
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: repository, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  await writeFile(join(repository, 'price.cjs'), original);
  await writeFile(join(repository, 'price.test.cjs'),
    "const test = require('node:test');const assert = require('node:assert/strict');test('count', () => assert.equal(require('./price.cjs')(), 3));\n");
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'Fixture');
  const launches = async () => (await readFile(join(root, 'launches'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

  const browser = await launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async () => {
    const page = await (await browser.newContext()).newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    return page;
  };
  const owner = await open();
  await signup(owner, host.url);
  await owner.evaluate(() => {
    db.tasks.push({
      id: 1, p: 0, s: 1, owner: 0, reviewer: -1, type: 0, bin: '', checks: [],
      events: [], date: '', minutes: 0, output: '', title: 'Fixture pass', desc: 'Return three.',
    });
    commit();
  });
  await synced(owner);
  const { code } = await owner.evaluate(() => api('invite', { label: 'Eli' }));
  const member = await open();
  await joinAsEli(member, host.url, code);

  const show = async (page) => {
    await page.evaluate(() => { closeChat(); openTask(1); openChat(true); });
    const panel = page.locator('vk-coding-work');
    await panel.waitFor();
    if (!await panel.locator('details').evaluate((item) => item.open)) await panel.locator('summary').click();
    return panel;
  };
  const panel = await show(member);
  const press = (name, on = panel) => on.getByRole('button', { name, exact: true }).first().click();

  await panel.getByLabel('Computer name').fill('Studio');
  await press('Connect computer');
  const connection = await panel.getByLabel('Worker connection').inputValue();
  assert.equal(JSON.parse(connection).workspace, await member.evaluate(() => session.workspace));
  const scratch = join(root, 'worker folder');
  const worker = spawn(vk, ['worker', 'serve', repository, scratch], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '';
  worker.stderr.on('data', (chunk) => { log += chunk; });
  const closed = new Promise((done) => worker.once('close', done));
  t.after(() => worker.exitCode === null && worker.kill('SIGKILL'));
  worker.stdin.end(connection);

  // The owner decides whether any worker runs. The member can't.
  await panel.getByText('Ask the workspace owner to allow them.', { exact: false }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Allow workers' }).count(), 0);
  const ownerPanel = await show(owner);
  await ownerPanel.getByLabel('Computer name').waitFor();
  assert.doesNotMatch(await ownerPanel.innerText(), /Studio|price-list/);
  await owner.evaluate(() => api('native/coding', { workspace: session.workspace, version: 1, command: { action: 'pause', paused: false } }));

  await panel.getByText('Review before running').waitFor({ timeout: 30_000 });
  const review = await panel.innerText();
  for (const shown of ['price-list', git('rev-parse', 'HEAD').slice(0, 12), 'Studio', 'Codex SDK', 'node --test',
    '12 minutes', '200 KB patch', 'Fixture pass', 'Return three.']) assert.ok(review.includes(shown), shown);
  assert.ok(!review.includes(root), 'The repository location stays on the worker');
  if (process.env.SHOTS) await member.screenshot({ path: join(process.env.SHOTS, 'review.png') });
  await press('Approve and run');
  await panel.getByText('List each file the work may change.', { exact: true }).waitFor();
  assert.deepEqual(await launches(), []);

  const results = () => member.evaluate(() => {
    const row = db.tasks[0];
    return { output: row.output, sources: (row.sources || []).length, stage: row.s };
  });
  const retitle = async (title) => {
    await member.evaluate(async (title) => {
      closeChat();
      await syncWorkspace();
      db.tasks[0].title = title;
      commit();
    }, title);
    await synced(member);
    await show(member);
    await panel.getByText(title, { exact: true }).waitFor();
  };
  await panel.getByLabel('Files it may change').fill('price.cjs');

  // Each way work can stop leaves one result, one launch and no saved patch.
  for (const [scenario, message] of [
    ['provider-fail', /agent/i], ['outside', /didn't approve/],
  ]) {
    await retitle('Fixture ' + scenario);
    await press('Approve and run');
    await panel.locator('.note').first().filter({ hasText: message }).filter({ hasText: 'Stopped' }).waitFor({ timeout: 60_000 });
    assert.equal((await results()).sources, 0);
    assert.doesNotMatch(await panel.innerText(), /private fixture error/);
  }
  await retitle('Fixture cancel');
  await press('Approve and run');
  await panel.getByText('Working', { exact: true }).waitFor({ timeout: 30_000 });
  // The owner can follow and stop it.
  await ownerPanel.getByText('Working', { exact: true }).waitFor({ timeout: 30_000 });
  for (let n = 0; n < 200 && (await launches()).at(-1) !== 'cancel'; n++) await pause(50);
  await press('Cancel work', ownerPanel);
  await panel.getByText('Cancelled. Nothing was saved.', { exact: true }).waitFor();
  await panel.getByText('Review before running').waitFor({ timeout: 30_000 });
  assert.equal((await results()).sources, 0);

  // A failing test keeps its patch. The retry replaces nothing.
  await retitle('Fixture test-fail');
  await press('Approve and run');
  await panel.getByText('Tests failed. The patch is in Results.', { exact: true }).waitFor({ timeout: 60_000 });
  await press('View results');
  await member.getByText(/^coding-[a-f0-9]{8}\.patch/).first().waitFor();
  assert.equal((await results()).sources, 2);

  await retitle('Fixture pass');
  const sent = [];
  member.on('request', (request) => {
    if (request.url().endsWith('/api/native/coding') && request.postDataJSON().command.action === 'approve')
      sent.push(request.postDataJSON());
  });
  await press('Approve and run');
  await panel.getByText('The patch and test output are in Results.', { exact: true }).waitFor({ timeout: 60_000 });
  await press('View results');
  await member.waitForFunction(() => db.tasks[0].sources?.length === 4);
  const done = await results();
  assert.match(done.output, /exit 0/);
  assert.equal(done.stage, 1, 'A person still reviews and moves the task');
  assert.equal(sent.length, 1);
  // Sending the same approval again returns the finished run.
  if (process.env.SHOTS) { await show(member); await panel.getByText('Ready for review').waitFor(); await panel.locator('details').evaluate((d) => d.scrollTo(0, 9999)); await member.screenshot({ path: join(process.env.SHOTS, 'done.png') }); }
  const again = await member.evaluate((body) => api('native/coding', body), sent[0]);
  assert.equal(again.data.status, 'succeeded');
  assert.deepEqual(await launches(), ['provider-fail', 'outside', 'cancel', 'test-fail', 'pass']);

  // Nothing touched the original. The worker prints the reviewed apply steps.
  assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), original);
  assert.equal(git('status', '--porcelain'), '');
  assert.ok(!JSON.stringify(await owner.evaluate(() => db.tasks[0])).includes(root), 'Shared results name no local folder');
  const steps = log.split('\n').filter((line) => /^ {2}vk worker coding (approve|apply) /.test(line));
  assert.equal(steps.length, 2, log);
  for (const step of steps) execFileSync('/bin/sh', ['-c', step.replace(/^ {2}vk/, '"$VK"')], { env: { ...env, VK: vk } });
  assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), corrected);

  // Losing edit access stops new work and the worker itself.
  const id = await member.evaluate(() => session.accounts[me].id);
  await owner.evaluate((id) => api('role', { id, previous: 'member', role: 'viewer' }), id);
  await Promise.race([closed, pause(30_000).then(() => assert.fail('The worker kept running'))]);
  assert.notEqual(worker.exitCode, 0);
  assert.deepEqual(errors, []);
});
