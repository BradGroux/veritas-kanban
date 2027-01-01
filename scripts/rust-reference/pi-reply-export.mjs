// Run against a local native build on macOS. All worktrees and browser data are disposable.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [binary] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary) && process.argv.length === 3, 'Pass the absolute path to vk.');
assert.equal(process.platform, 'darwin', 'The native Pi executable fixture requires macOS.');
const { chromium } = createRequire(new URL('../../standalone/package.json', import.meta.url))('playwright');
const peer = fileURLToPath(new URL(
  '../../crates/veritas-api/src/task/providers/pi_adapter/inert-peer.rs',
  import.meta.url,
));
const filename = 'VERITAS-review.txt';
const exactReply = 'Inert Pi review reply.';
const root = await realpath(await mkdtemp(join(tmpdir(), 'vk-pi-reply-export-')));
const executable = join(root, 'inert-pi');
const canary = join(root, 'outside');
const children = new Map();

function git(path, ...args) {
  return execFileSync('/usr/bin/git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-C', path, ...args,
  ], {
    env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function start(dir, worktree, revision, pin) {
  const child = spawn(binary, ['serve', '--task-preview', '--data', join(dir, 'data'), '--port', '0'], {
    env: {
      PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: join(dir, 'scratch'),
      VERITAS_NATIVE_PI: '1', VERITAS_NATIVE_PI_EXECUTABLE: executable, VERITAS_NATIVE_PI_SHA256: pin,
      VERITAS_NATIVE_PI_MODEL: 'fixture-native-pi', VERITAS_NATIVE_PI_WORKTREE: worktree,
      VERITAS_NATIVE_PI_REVISION: revision,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  children.set(child, closed);
  let stdout = '', stderr = '', failure;
  child.once('error', error => { failure = error; });
  child.stdout.on('data', buffer => { stdout = (stdout + buffer).slice(-4096); });
  child.stderr.on('data', buffer => { stderr = (stderr + buffer).slice(-4096); });
  const deadline = Date.now() + 8000;
  let origin;
  while (Date.now() < deadline && !origin) {
    if (failure) throw failure;
    assert.equal(child.exitCode, null, stderr);
    origin = /VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)?.[1];
    if (!origin) await pause(25);
  }
  assert.ok(origin, stderr || 'Expected a local listener.');
  return { origin, child };
}

async function stop(child) {
  child.kill('SIGTERM');
  const closed = children.get(child);
  await Promise.race([closed, pause(3000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await closed;
  children.delete(child);
}

async function openTaskChat(page, reopen = false) {
  await page.waitForSelector('header');
  await page.waitForFunction(() => typeof openTask === 'function' && typeof session !== 'undefined' && session.piReview === 'fixture-native-pi');
  await page.evaluate(() => { openTask(7); switchSection('Run'); });
  // Ask in chat creates a new thread. Reopen the existing one from the header.
  if (reopen) return page.locator('header .chat-launch').press('Enter');
  await page.getByRole('button', { name: 'Ask in chat', exact: true }).press('Enter');
}

async function check(browser, width, theme, pin) {
  const dir = join(root, String(width));
  await mkdir(dir);
  await mkdir(join(dir, 'scratch'));
  const main = join(dir, 'main'), worktree = join(dir, 'review');
  await mkdir(main);
  git(main, 'init', '--quiet');
  await writeFile(join(main, 'approved-context'), 'Fictional checked-out result');
  await symlink(canary, join(main, 'outside-link'));
  await writeFile(join(main, '.gitignore'), '.agents/\n');
  git(main, 'add', '.');
  git(main, 'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture');
  const revision = git(main, 'rev-parse', 'HEAD');
  git(main, 'worktree', 'add', '--quiet', '--detach', worktree, revision);
  await mkdir(join(worktree, '.agents', 'skills'), { recursive: true });

  const { origin, child } = await start(dir, worktree, revision, pin);
  let cookie, actor;
  const call = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body ? { origin, 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie, 'x-veritas-user': actor } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    const reply = await response.json();
    assert.equal(response.status, 200, path + ': ' + (reply.error ?? ''));
    return { reply, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  };
  try {
    const setup = await call('setup', {
      username: 'fixture-export-owner', name: 'Fixture Export Owner', password: 'Fictional export owner phrase 86',
    });
    cookie = setup.cookie;
    actor = setup.reply.actor;
    const { reply: probe } = await call('pi/check', {});
    assert.equal(probe.enabled, true);
    assert.equal(probe.synthetic, false);
    const { reply: state } = await call('state');
    assert.equal(state.piReviewExport, true);
    await call('save', {
      name: 'Fixture Export Owner', mutation: randomUUID(), revision: state.revision, version: state.version,
      data: {
        ...(state.shared ?? {}), ...state.prefs, projects: ['Fixture project'], types: ['Work'],
        templates: [], messages: [], tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task',
          desc: '', date: '', priority: 2, owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      },
    });
    const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
    try {
      const split = cookie.indexOf('=');
      await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: origin }]);
      const outside = [], writes = [], previews = [];
      await context.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) {
          outside.push(url.origin);
          return route.abort();
        }
        if (url.pathname === '/api/agent/controls' && request.method() === 'POST') {
          const body = request.postDataJSON();
          if (body.action === 'previewPiReview') previews.push(body);
          if (body.action === 'savePiReview') writes.push(body);
        }
        return route.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(origin);
      await page.waitForSelector('header');
      await page.evaluate(dark => { if (isDark(db) !== dark) action('theme'); }, theme === 'dark');
      await page.waitForFunction(() => !saving && !queued && !failed);
      await page.locator(theme === 'dark' ? 'body.dark' : 'body:not(.dark)').waitFor();
      await openTaskChat(page);
      const exportButton = page.getByRole('button', { name: 'Review Pi reply export', exact: true });
      assert.equal(await exportButton.count(), 0);
      const message = 'Fictional reviewed Pi worktree-read-only export';
      await page.getByRole('combobox', { name: 'Agent' }).selectOption('Pi');
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(message);
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await send.press('Enter');
      await page.locator('.cloud-preview[open] pre').filter({ hasText: message }).waitFor();
      await send.press('Enter');
      await exportButton.waitFor();
      const panel = page.getByRole('dialog', { name: 'Review Pi reply export', exact: true });
      const opened = async () => {
        await exportButton.press('Enter');
        await panel.getByText('Review the exact reply before saving.', { exact: true }).waitFor();
        assert.equal(await panel.locator('[data-pi-reply] p').textContent(), exactReply);
        assert.equal(await panel.locator('code').textContent(), filename);
        assert.equal(await panel.locator('input, textarea, [contenteditable=true]').count(), 0);
        assert.equal(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
      };
      await opened();
      assert.equal(await panel.locator('h1').evaluate(heading => heading === document.activeElement), true);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await exportButton.evaluate(button => button === document.activeElement), true);
      assert.deepEqual(writes, []);
      await assert.rejects(readFile(join(worktree, filename)), { code: 'ENOENT' });

      await page.waitForFunction(() => !saving && !queued && !failed);
      await page.reload();
      await openTaskChat(page, true);
      await opened();
      if (width === 390) await writeFile(join(worktree, 'approved-context'), 'Changed fixture file');
      await panel.getByRole('button', { name: 'Save reviewed reply', exact: true }).press('Enter');
      if (width === 390) {
        await panel.getByRole('status').filter({ hasText: 'The host could not confirm this export.' }).waitFor();
        await assert.rejects(readFile(join(worktree, filename)), { code: 'ENOENT' });
        assert.equal(await readFile(join(worktree, 'approved-context'), 'utf8'), 'Changed fixture file');
      } else {
        await panel.getByText('Saved VERITAS-review.txt.', { exact: true }).waitFor();
        assert.equal(await readFile(join(worktree, filename), 'utf8'), exactReply);
        assert.equal(await readFile(join(worktree, 'approved-context'), 'utf8'), 'Fictional checked-out result');
      }
      await assert.rejects(readFile(join(main, filename)), { code: 'ENOENT' });
      assert.deepEqual(outside, []);
      assert.equal(previews.length, 2);
      assert.equal(writes.length, 1);
      assert.deepEqual(Object.keys(writes[0]).sort(), ['action', 'attemptId', 'consent', 'task', 'threadId']);
      assert.deepEqual({ ...writes[0], action: 'previewPiReview', consent: undefined },
        { ...previews[0], consent: undefined });
      assert.deepEqual(previews[0], previews[1]);
      await panel.getByRole('button', { name: 'Done', exact: true }).press('Enter');
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await exportButton.count(), 0);
    } finally {
      await context.close();
    }
  } finally {
    await stop(child);
  }
}

let browser;
try {
  await writeFile(canary, 'Disposable fixture marker only.');
  execFileSync(process.env.RUSTC ?? 'rustc', [
    '--edition', '2024', '-C', 'codegen-units=1', peer, '-o', executable,
  ], {
    env: { ...process.env, VK_PI_FIXTURE_CANARY: canary, VK_PI_FIXTURE_VERSION: '1.12.0' },
    timeout: 60_000,
  });
  const pin = createHash('sha256').update(await readFile(executable)).digest('hex');
  browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
  await check(browser, 1280, 'light', pin);
  await check(browser, 390, 'dark', pin);
  console.log('Pi reply export passed in desktop light and phone dark.');
} finally {
  await browser?.close();
  await Promise.all([...children.keys()].map(stop));
  await rm(root, { recursive: true, force: true });
}
