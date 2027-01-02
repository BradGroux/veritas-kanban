// Verify the real compiled Rust rule calls made by Personal UI controls offline.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { signup, start, synced } from '../../standalone/test/support.js';

const [binary, mode] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary) && ['', '--webkit'].includes(mode ?? '') && process.argv.length <= 4);
process.env.VERITAS_TEST_NATIVE = binary;
const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const engine = mode === '--webkit' ? 'webkit' : 'chromium';
const browser = await require('playwright')[engine].launch(engine === 'chromium'
  ? { channel: 'chrome', args: ['--disable-background-networking'] }
  : {});
let host;

try {
  host = await start();
  const wasm = await fetch(host.url + '/personal-core.wasm');
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  const sha256 = createHash('sha256').update(Buffer.from(await wasm.arrayBuffer())).digest('hex');
  const team = await browser.newContext({
    viewport: engine === 'webkit' ? { width: 390, height: 820 } : { width: 1280, height: 900 },
    colorScheme: engine === 'webkit' ? 'dark' : 'light',
  });
  const teamBridgeRequests = [];
  await team.route('**/personal-core.*', route => {
    teamBridgeRequests.push(route.request().url());
    return route.abort();
  });
  const shared = await team.newPage();
  await signup(shared, host.url);
  await shared.evaluate(() => action('automationEditor'));
  await shared.getByRole('button', { name: 'Preview workflow', exact: true }).click();
  await shared.getByText(/Simulation · agent/).waitFor();
  await shared.keyboard.press('Escape');
  await shared.evaluate(async () => (await import('/portable.js')).openTransfer());
  await shared.locator('[aria-controls="transfer-in"]').click();
  assert.deepEqual(teamBridgeRequests, []);
  await team.close();
  const context = await browser.newContext({
    viewport: engine === 'webkit' ? { width: 390, height: 820 } : { width: 1280, height: 900 },
    colorScheme: engine === 'webkit' ? 'dark' : 'light',
  });
  // Observe only rule names in the real exports. Every call reaches the original
  // Rust module and returns its unmodified output.
  await context.addInitScript(() => {
    window.personalRuleCalls = [];
    const instantiate = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = async (...parameters) => {
      const compiled = await instantiate(...parameters);
      const exports = compiled.instance?.exports;
      if (!exports?.abi_version || !exports?.reserve_inputs || !exports?.execute) return compiled;
      let input, length;
      return {
        module: compiled.module,
        instance: {
          exports: {
            ...exports,
            reserve_inputs(size) {
              length = size;
              input = exports.reserve_inputs(size);
              return input;
            },
            execute() {
              const data = new Uint8Array(exports.memory.buffer, input, length);
              const request = JSON.parse(new TextDecoder().decode(data));
              window.personalRuleCalls.push(request.action);
              return exports.execute();
            },
          },
        },
      };
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const outside = [];
  const errors = [];
  const bodies = [];
  page.on('pageerror', error => errors.push(error.message));
  context.on('request', request => {
    if (new URL(request.url()).origin !== host.url) outside.push(request.url());
    if (request.postData()) bodies.push(request.postData());
  });
  await page.goto(host.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await host.stop();
  assert.equal(await fetch(host.url + '/health').then(() => false, () => true), true);
  await page.reload();
  await page.waitForSelector('header');
  await synced(page);
  assert.equal(await page.locator('html').getAttribute('data-personal-offline'), '');
  assert.ok(await page.evaluate(() => personalRuleCalls.includes('ping')));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.keyboard.press('n');
  await page.locator('.screen input[name=title]').fill('Keep my existing offline task');
  await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);

  await page.evaluate(() => action('automationEditor'));
  const press = name => page.getByRole('button', { name, exact: true }).click();
  await press('Preview workflow');
  await page.getByText(/Simulation · agent/).waitFor();
  await press('Use example reply');
  await page.getByText(/Simulation · approval/).waitFor();
  await press('Simulate approval');
  await page.getByText(/Simulation · complete/).waitFor();
  assert.equal(await page.evaluate(() => personalRuleCalls.filter(name => name === 'workflow.simulate').length), 3);
  await page.keyboard.press('Escape');

  await page.evaluate(async () => (await import('/portable.js')).openTransfer());
  await page.locator('[aria-controls="transfer-in"]').click();
  const asset = {
    format: 'veritas-work-transfer', version: 1, source: 'fictional-approved-board',
    projects: ['Approved transfer'],
    tasks: [{
      id: 3, project: 0, title: 'Follow the imported task', type: 'Content',
      priority: 2, date: '2028-02-29', area: '', stage: 2,
      checks: [['Verify', false]], parent: null, links: [{ kind: 'dependsOn', v: 1, target: 7 }], description: '',
    }, {
      id: 7, project: 0, title: 'Imported prerequisite', type: 'Content',
      priority: 2, date: '', area: '', stage: 0, checks: [], parent: null, links: [], description: '',
    }],
  };
  const upload = data => page.locator('.issue-import input[type=file]').setInputFiles({
    name: 'offline-work.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  const preview = page.locator(".issue-import [role=status]:has-text('Only this personal profile')");
  const before = await page.evaluate(async () => {
    const current = await api('state');
    return { revision: current.revision, tasks: current.shared.tasks };
  });
  const invalid = structuredClone(asset);
  invalid.tasks[0].links[0].target = 999;
  await upload(invalid);
  await page.waitForSelector(".issue-import [role=alert]:has-text('Choose another task')");
  assert.equal(await page.locator('.issue-import .primary').isVisible(), false);
  assert.equal(await page.evaluate(async () => (await api('state')).revision), before.revision);

  await upload(asset);
  await preview.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Work transfer preview');
  assert.equal(await page.evaluate(async () => (await api('state')).shared.tasks.length), 1);
  assert.equal(await page.evaluate(() => personalRuleCalls.filter(name => name === 'work.transfer').length), 2);
  await press('Import into new projects');
  await page.locator('.issue-import').waitFor({ state: 'detached' });
  await page.reload();
  await page.waitForSelector('header');
  await synced(page);
  const after = await page.evaluate(async () => (await api('state')).shared);
  assert.deepEqual(after.tasks[0], before.tasks[0]);
  assert.deepEqual(after.tasks.map(task => task.title),
    ['Keep my existing offline task', 'Follow the imported task', 'Imported prerequisite']);
  assert.equal(after.tasks[1].date, '2028-02-29');
  assert.equal(after.tasks[1].s, 0);
  assert.equal(after.tasks[1].owner, -1);
  assert.deepEqual(after.tasks[1].links, [{ v: 1, kind: 'dependsOn', target: after.tasks[2].id }]);
  assert.deepEqual(outside, []);
  assert.deepEqual(bodies, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    engine, moduleSha256: sha256, serverStopped: true, rustWorkflowCalls: 3, rustTransferCalls: 2,
    badTransferPreservedRevision: true, reviewBeforeSave: true, retainedExistingTask: true,
    remappedLinks: true, restoredAfterReload: true, outboundRequests: 0, teamOptionalAssetRequests: 0,
  }, null, 2));
} finally {
  try { await browser.close(); } finally { await host?.close(); }
}
