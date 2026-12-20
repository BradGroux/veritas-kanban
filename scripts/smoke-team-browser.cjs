// Run from the repository root after building shared, server and web.
// Both endpoints bind only to loopback. Fixtures and the TLS key live in a private temporary directory.
const path = require('node:path'),
  process = require('node:process'),
  root = process.cwd(),
  { chromium } = require('@playwright/test'),
  { spawn, execFileSync } = require('node:child_process'),
  fs = require('node:fs'),
  net = require('node:net'),
  http = require('node:http'),
  https = require('node:https'),
  os = require('node:os'),
  console = require('node:console'),
  { setTimeout, clearTimeout } = require('node:timers'),
  { URL } = require('node:url'),
  { once } = require('node:events'),
  assert = require('node:assert/strict'),
  key = () => require('node:crypto').randomBytes(32).toString('hex');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk83-')),
  host = '127.0.0.1',
  wait = (ms) => new Promise((r) => setTimeout(r, ms));
const capacityArg = process.argv.indexOf('--capacity');
const recoveryMode = process.argv.includes('--recovery');
const journeyMode = process.argv.includes('--journey');
const reviewMode = process.argv.includes('--review');
const teamFixture = capacityArg !== -1 || recoveryMode || journeyMode || reviewMode;
const capacity = capacityArg === -1 ? undefined : Number(process.argv[capacityArg + 1]);
const capacityCheck = process.argv.includes('--fixture-check');
let lock, server, browser, proxy, page;
const tunnels = new Set();
let socketCount = 0;
(async () => {
  for (const name of Object.keys(process.env))
    if (name.startsWith('VERITAS_')) delete process.env[name];
  process.env.DATA_DIR = dir;
  process.env.VERITAS_ADMIN_KEY = key();
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      'test.key',
      '-out',
      'test.pem',
    ],
    { cwd: dir, stdio: 'ignore' }
  );
  const free = net.createServer();
  free.listen(0, host);
  await once(free, 'listening');
  const port = free.address().port;
  await new Promise((r) => free.close(r));
  const headers = (req) => {
    const forwarded = { ...req.headers };
    const client = Number(forwarded['x-vk-fixture-client']);
    delete forwarded['x-vk-fixture-client'];
    return {
      ...forwarded,
      'x-forwarded-for':
        teamFixture && Number.isInteger(client) && client >= 1 && client <= 254
          ? '192.0.2.' + client
          : req.socket.remoteAddress,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': req.headers.host,
    };
  };
  proxy = https.createServer(
    { key: fs.readFileSync(dir + '/test.key'), cert: fs.readFileSync(dir + '/test.pem') },
    (req, res) => {
      const p = http.request(
        { host, port, path: req.url, method: req.method, headers: headers(req) },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        }
      );
      p.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(p);
    }
  );
  proxy.on('upgrade', (req, socket, head) => {
    const p = http.request({ host, port, path: req.url, headers: headers(req) });
    p.on('upgrade', (r, s, h) => {
      socketCount++;
      tunnels.add(socket);
      socket.once('close', () => {
        s.destroy();
        tunnels.delete(socket);
      });
      s.once('close', () => socket.destroy());
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          Object.entries(r.headers)
            .map(([k, v]) => k + ': ' + v + '\r\n')
            .join('') +
          '\r\n'
      );
      if (h.length) socket.write(h);
      if (head.length) s.write(head);
      s.on('error', () => socket.destroy());
      socket.on('error', () => s.destroy());
      socket.pipe(s).pipe(socket);
    });
    p.on('response', (r) => {
      r.resume();
      socket.destroy();
    });
    p.on('error', () => socket.destroy());
    p.end();
  });
  proxy.listen(0, host);
  await once(proxy, 'listening');
  const origin = 'https://' + host + ':' + proxy.address().port;
  const { provisionTeam } = await import(
    require('node:url').pathToFileURL(root + '/server/dist/storage/sqlite/team-store.js').href
  );
  const plan = {
      server: origin,
      parent: dir,
      name: 'Offline Test Team',
      owner: 'alex',
      login: 'alex',
    },
    password = key().slice(0, 24);
  const dry = await provisionTeam(plan),
    team = await provisionTeam(plan, { confirmation: dry.confirmation, password });
  const agents =
    capacityArg === -1 ? [] : ['load-agent-1', 'load-agent-2'].map((id) => ({ id, key: key() }));
  const env = {
    HOME: dir,
    PATH: process.env.PATH,
    DATA_DIR: team.root,
    HOST: host,
    PORT: String(port),
    VERITAS_STORAGE: 'sqlite',
    NODE_ENV: 'production',
    VERITAS_SQLITE_HOST_ID: 'fixture-host',
    VERITAS_SQLITE_TOPOLOGY: 'single-host',
    VERITAS_BROWSER_PASSWORD_ENABLED: 'true',
    VERITAS_PUBLIC_ORIGIN: origin,
    TRUST_PROXY: teamFixture ? 'loopback' : process.argv[2] || 'loopback',
    VERITAS_BROWSER_IDLE_SECONDS: process.argv.includes('--expire') ? '12' : '120',
    VERITAS_BROWSER_WORKSPACE_ID: 'local',
    VERITAS_ADMIN_KEY: process.env.VERITAS_ADMIN_KEY,
    VERITAS_JWT_SECRET: key(),
    VERITAS_API_KEYS: agents.map((a) => `${a.id}:${a.key}:agent`).join(','),
    VERITAS_REMOTE_MODE: 'true',
    DOTENV_CONFIG_PATH: path.join(dir, 'absent'),
  };
  lock = path.join(team.root, '.veritas-kanban', 'veritas.db.owner.lock');
  async function start() {
    server = spawn(process.execPath, [root + '/server/dist/index.js'], {
      cwd: dir,
      env,
      stdio: 'ignore',
    });
    for (let i = 0; i < 120; i++) {
      if (server.exitCode !== null) throw Error('server exited');
      try {
        if ((await globalThis.fetch('http://' + host + ':' + port + '/', { method: 'HEAD' })).ok)
          return;
      } catch {
        // The listener may still be starting.
      }
      await wait(100);
    }
    throw Error('Team fixture failed readiness');
  }
  await start();
  browser = await chromium.launch({ headless: true });
  if (teamFixture) {
    const fixture = {
      root,
      dir,
      team,
      plan,
      password,
      origin,
      browser,
      start,
      stopServer,
      tunnels,
      env,
      key,
      agents,
    };
    if (recoveryMode) await require('./team-recovery.cjs').runRecovery(fixture);
    else if (reviewMode) await require('./team-review.cjs').runReview(fixture);
    else if (journeyMode) await require('./team-journey.cjs').runJourney(fixture);
    else await require('./team-capacity.cjs').runCapacity(fixture, capacity, capacityCheck);
    return;
  }
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  page = await ctx.newPage();
  page.setDefaultTimeout(6500);
  const failed = [];
  page.on('response', (r) => {
    if (r.status() >= 400) failed.push(r.status() + ' ' + new URL(r.url()).pathname);
  });
  await page.goto(origin);
  await page.getByLabel('Username').fill('alex');
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const create = page.getByRole('button', { name: 'New Task', exact: true }).first();
  await create.waitFor();
  const cookies = await ctx.cookies();
  assert(
    cookies.some(
      (c) =>
        c.name === '__Host-veritas_browser_session' &&
        c.httpOnly &&
        c.secure &&
        c.sameSite === 'Lax'
    )
  );
  // A top-level navigation from outside the workspace followed by a same-origin read.
  const second = await ctx.newPage();
  second.setDefaultTimeout(6500);
  await second.setContent('<a href="' + origin + '">Visit board</a>');
  await second.getByText('Visit board').click();
  await second.getByText('0 tasks', { exact: true }).first().waitFor();
  await create.click();
  const createPage = page.getByRole('region', { name: 'Create New Task', exact: true });
  await createPage.waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  const title = 'Verify shared board';
  await createPage.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await createPage.getByRole('button', { name: 'Create Task', exact: true }).click();
  await page.getByText(title, { exact: true }).first().waitFor();
  console.log('task created');
  await second.getByText(title, { exact: true }).first().waitFor();
  console.log('live update');
  await page.reload();
  await page.getByText(title, { exact: true }).first().waitFor();
  console.log('reload');
  assert.deepEqual(failed, []);
  assert.equal((await ctx.request.get(origin + '/api/health')).status(), 200);
  assert.equal((await ctx.request.get(origin + '/api/config')).status(), 403);
  assert.equal((await ctx.request.get(origin + '/api/auth/diagnostics')).status(), 403);
  const before = socketCount;
  assert(before > 0);
  for (const socket of tunnels) socket.destroy();
  for (let i = 0; i < 100 && socketCount === before; i++) await wait(100);
  assert(socketCount > before, 'Expected a reconnect');
  const status = await ctx.request.get(origin + '/api/auth/status');
  const a = await status.json();
  assert.equal(a.team.userId, plan.owner);
  assert.equal((await ctx.request.get(origin + '/api/tasks?workspaceId=other')).status(), 403);
  assert.equal(
    (
      await ctx.request.post(origin + '/api/auth/browser/logout', {
        headers: { Origin: origin },
        data: {},
      })
    ).status(),
    403
  );
  assert.equal(
    (
      await ctx.request.get(origin + '/api/auth/status', {
        headers: { Origin: 'https://other.example.org' },
      })
    ).status(),
    403
  );
  if (process.argv.includes('--html')) {
    const taskId = await page
      .locator('[data-task-id]')
      .filter({ hasText: title })
      .first()
      .getAttribute('data-task-id');
    assert(taskId);
    const { verifyHtmlJourney } = await import('./native-ui/html-journey.mjs');
    await verifyHtmlJourney(page, taskId);
    console.log('Verified authenticated HTML preview under production headers');
    return;
  }
  if (process.argv.includes('--invite')) {
    await page.getByRole('button', { name: 'Session menu' }).first().click();
    await page.getByRole('button', { name: 'Members & Permissions' }).click();
    await page.getByRole('tab', { name: 'Invitations', exact: true }).click();
    const email = 'recipient@example.org';
    await page.locator('#invite-email').fill(email);
    await page.getByRole('button', { name: 'Create invitation' }).click();
    const codeField = page.getByLabel('Invitation code', { exact: true });
    const original = await codeField.inputValue();
    const renewed = page.waitForResponse((r) => r.url().endsWith('/resend'));
    await page.getByRole('button', { name: 'Resend invitation for ' + email }).click();
    assert.equal((await renewed).status(), 201);
    await page.waitForFunction(
      (old) => globalThis.document.querySelector('[aria-label="Invitation code"]')?.value !== old,
      original
    );
    const code = await codeField.inputValue();
    assert(code.length === 64 && code !== original);
    await second.close();
    await page.close();
    await stopServer();
    assert.equal(server.exitCode, 0);
    assert(!fs.existsSync(lock));
    const databasePath = path.join(team.root, '.veritas-kanban', 'veritas.db');
    assert(
      !['-wal', '-shm', '-journal'].some((s) => fs.existsSync(databasePath + s)),
      'Expected a stopped SQLite writer'
    );
    const operator = (action, args, input) => {
      console.log(action, args.includes('--dry-run') ? 'preview' : 'apply');
      return JSON.parse(
        execFileSync(
          process.execPath,
          [
            root + '/server/dist/scripts/' + action + '.js',
            '--database',
            databasePath,
            '--user',
            'sam',
            ...args,
          ],
          { env, cwd: dir, input, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8' }
        )
      );
    };
    const preview = operator('team-invitation', ['--email', email, '--dry-run'], code);
    assert.equal(preview.info.role, 'member');
    operator('team-invitation', ['--email', email, '--confirm', preview.confirmation], code);
    const enrollment = ['--action', 'enroll', '--login', 'sam'];
    const review = operator('browser-account', [...enrollment, '--dry-run'], '');
    const userPassword = key().slice(0, 24);
    operator('browser-account', [...enrollment, '--confirm', review.confirmation], userPassword);
    await start();
    page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(origin);
    await page.getByText(title, { exact: true }).first().waitFor();
    const member = await browser.newContext({ ignoreHTTPSErrors: true });
    const recipient = await member.newPage();
    recipient.setDefaultTimeout(8000);
    await recipient.goto(origin);
    await recipient.getByLabel('Username').fill('sam');
    await recipient.locator('input[name=password]').fill(userPassword);
    await recipient.getByRole('button', { name: 'Sign in', exact: true }).click();
    await recipient.getByText(title, { exact: true }).first().waitFor();
    const current = await (await member.request.get(origin + '/api/auth/status')).json();
    assert.equal(current.userId, 'sam');
    assert.equal(current.team.role, 'member');
    assert.equal(
      (await member.request.get(origin + '/api/identity/workspaces/local/invitations')).status(),
      403
    );
    await page.getByRole('button', { name: 'Session menu' }).first().click();
    await page.getByRole('button', { name: 'Security Settings' }).click();
    const panel = page.getByRole('region', { name: 'Member browser sessions' });
    await panel.getByRole('button', { name: 'Sign out this session' }).click();
    await page.getByRole('button', { name: 'Confirm sign out' }).click();
    await recipient.getByLabel('Username').waitFor();
    assert.equal(await recipient.getByText(title, { exact: true }).count(), 0);
    const baseline = socketCount;
    await wait(4000);
    assert.equal(socketCount, baseline, 'Revoked session reconnected');
    await page.reload();
    await page.getByText(title, { exact: true }).first().waitFor();
    console.log('Verified targeted member sign-out and continuing owner access');
    console.log(
      'Verified invitation replacement, offline acceptance, enrollment, restart and independent member access'
    );
    return;
  }
  await page.getByRole('button', { name: 'Session menu' }).first().click();
  await page.getByRole('button', { name: 'Security Settings' }).click();
  await page.getByLabel('Current Password', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Sign out this browser' }).click();
  await page.getByRole('button', { name: 'Confirm sign out' }).click();
  for (const client of [page, second]) {
    await client.getByLabel('Username').waitFor();
    assert.equal(await client.getByText(title, { exact: true }).count(), 0);
  }
  const after = socketCount;
  await wait(1500);
  assert.equal(socketCount, after, 'Unexpected reconnect after logout');
  console.log('Verified browser logout and cleared views', env.TRUST_PROXY);
  if (process.argv.includes('--expire')) {
    const phone = process.argv.includes('--phone');
    if (phone) {
      await second.close();
      await page.close();
      const mobile = await browser.newContext({
        ignoreHTTPSErrors: true,
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      });
      page = await mobile.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(origin);
      await page.getByLabel('Username').tap();
      await page.setViewportSize({ width: 390, height: 480 });
    }
    await page.getByLabel('Username').fill('alex');
    await page.locator('input[name=password]').fill(password);
    if (phone) {
      await page.setViewportSize({ width: 640, height: 240 });
      await page.locator('input[name=password]').tap();
      assert(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth
        )
      );
      await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
      await page.setViewportSize({ width: 390, height: 844 });
    } else await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByText(title, { exact: true }).first().waitFor();
    if (phone) {
      await page.context().setOffline(true);
      await wait(500);
      await page.context().setOffline(false);
      await page.reload();
      await page.getByText(title, { exact: true }).first().waitFor();
      console.log('Phone reopened after interrupted connectivity');
      const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
      const board = nav.getByRole('button', { name: 'Mobile board' });
      await board.tap();
      await page.locator('#mobile-board-columns').waitFor();
      const alerts = nav.getByRole('button', { name: 'Mobile notifications' });
      await alerts.tap();
      const heading = page.getByRole('heading', { name: 'Notifications', level: 1 });
      await heading.waitFor();
      assert.equal(await alerts.getAttribute('aria-current'), 'page');
      assert.equal(await nav.locator('[aria-current="page"]').count(), 1);
      const toolbar = await page.locator('.desktop-app-header').boundingBox();
      assert(
        (await heading.boundingBox()).y >= toolbar.y + toolbar.height - 1,
        'Notifications title must clear the mobile toolbar'
      );
      await board.tap();
      await heading.waitFor({ state: 'hidden' });
      await page.getByText(title, { exact: true }).first().waitFor();
      assert.equal(await board.getAttribute('aria-current'), 'page');
      console.log('Phone returned from Notifications to Board');
    }
    await page.getByLabel('Username').waitFor({ timeout: 20000 });
    if (phone) {
      await page.reload();
      await page.getByLabel('Username').waitFor();
    }
    assert.equal(await page.getByText(title, { exact: true }).count(), 0);
    const count = socketCount;
    await wait(1500);
    assert.equal(count, socketCount);
    console.log('Quiet browser returned to login on expiry');
  }
})()
  .catch((e) => {
    console.error(e.name, e.message.split('\n')[0].slice(0, 125));
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    for (const tunnel of tunnels) tunnel.destroy();
    proxy?.close();
    await stopServer();
    const clean = server?.exitCode === 0 && !fs.existsSync(lock);
    fs.rmSync(dir, { recursive: true, force: true });
    if (!clean) {
      console.error('Check server shutdown and ownership release');
      process.exitCode = 1;
    }
  });

async function stopServer() {
  if (server && server.exitCode === null) {
    const stopped = once(server, 'exit');
    server.kill('SIGTERM');
    const timer = setTimeout(() => server.kill('SIGKILL'), 14000);
    await stopped;
    clearTimeout(timer);
  }
}
