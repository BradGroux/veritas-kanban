// Opt-in local integration. Uses the signed-in Codex CLI on fictional files.
// Chrome supplies the native message bridge so the current web source can be tested without packaging.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { fixture } from '../../mac/runner/fixture.mjs';
import { execute } from '../../mac/runner/run.mjs';
import { launch, start, synced } from './support.js';

assert.equal(process.env.VERITAS_LIVE_CHAT_CODING, '1', 'Explicitly enable the live Codex check.');
const job = fixture();
const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: job.repository, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const server = await start();
let browser;
let calls = 0;
try {
  browser = await launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.exposeFunction('fixtureCodingBridge', async input => {
    assert.equal(++calls, 1);
    assert.equal(input.action, 'run');
    assert.equal(input.profile, 'codex-cli');
    assert.equal(input.title, job.title);
    assert.equal(input.description, job.description);
    const result = await execute({ ...job, profile: input.profile }, () => {}, AbortSignal.timeout(120000));
    assert.equal(result.revision, revision);
    assert.equal(result.exit, 0);
    assert.equal(result.command, 'node --test');
    assert.equal(git('status', '--porcelain'), '');
    return result;
  });
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { codingTask: { postMessage: window.fixtureCodingBridge } } };
  });
  await page.goto(server.url + '/?personal');
  await page.waitForSelector('header');
  await page.evaluate(({ title, description }) => {
    db.tasks.push({ id: 1, p: 0, title, desc: description, s: 1, owner: 0,
      reviewer: -1, type: 0, bin: '', checks: [], events: [], date: '', minutes: 0, output: '' });
    commit();
    openTask(1);
  }, { title: job.title, description: job.description });
  await synced(page);
  await page.locator('.chat-launch').click();
  await page.getByRole('button', { name: 'Assign coding work', exact: true }).click();
  await page.locator('#coding-provider').selectOption('codex-cli');
  await page.getByRole('button', { name: 'Choose repository…', exact: true }).click();
  await page.waitForFunction(() => db.tasks[0].sources?.some(file => file.name.endsWith('.patch')), null, { timeout: 135000 });
  await synced(page);
  await page.reload();
  await page.waitForSelector('header');
  const row = await page.evaluate(() => db.tasks[0]);
  assert.match(row.output, /node --test · exit 0/);
  const patch = row.sources.find(file => file.name.endsWith('.patch'));
  assert.ok(row.sources.find(file => file.name.endsWith('.txt')));
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain'), '');
  execFileSync('/usr/bin/git', ['apply', '--index', '-'], { cwd: job.repository, input: Buffer.from(patch.bytes, 'base64') });
  assert.equal(git('diff', '--cached', '--name-only'), 'price.cjs');
  execFileSync(process.execPath, ['--test'], { cwd: job.repository, timeout: 15000, stdio: 'pipe' });
  await page.evaluate(() => openTask(1));
  await page.getByRole('button', { name: 'Results', exact: true }).click();
  await page.getByRole('button', { name: 'Send to review', exact: true }).click();
  await synced(page);
  assert.equal(await page.evaluate(() => task().s), 2);
  await page.getByRole('button', { name: 'Approve and complete', exact: true }).click();
  const review = page.locator('form[data-form="approve"]');
  await review.locator('textarea').fill('Applied the patch to the disposable repository and ran the original tests.');
  await review.getByRole('button', { name: 'Approve', exact: true }).click();
  await synced(page);
  await page.reload();
  await page.waitForSelector('header');
  await page.waitForFunction(() => typeof db !== 'undefined' && db?.tasks[0]?.decision === 'Approved');
  const approved = await page.evaluate(() => db.tasks[0]);
  assert.equal(approved.s, 3);
  assert.equal(approved.events.findLast(event => event[3] === 'decision')[4].output, row.output);
  console.log('Live Codex CLI assignment from Chat saved a verified patch and test output. The personal board review approved the saved work and survived reload. Chrome supplied the bridge.');
} finally {
  await browser?.close();
  await server.close();
  await rm(job.repository, { recursive: true, force: true });
}
