// Compare the unchanged workspace browser and HTTP workflow protocol on loopback.
// Only generated IDs, wall clocks, and a wait label containing its clock are normalized.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { launch, signup, synced } from '../../standalone/test/support.js';
import { expect, workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary === '--reference' || (binary && isAbsolute(binary)), 'Choose an absolute path to vk or --reference.');
const label = 'Release check';
const result = 'Confirm rollback';
const edition = {
  name: label, edition: 1, trigger: 'manual', steps: [
    { kind: 'wait', seconds: 2, next: 1 },
    { kind: 'approval', label: 'Release owner', next: 2 },
    { kind: 'result', label: 'Confirmed', field: 'title' },
  ],
};

async function capture(browser, root, name, native) {
  const host = await workspaceFixture(root, name, native);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await host.start({ teamMode: false });
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort());
    await signup(page, host.origin);
    const scope = await page.evaluate(async () => {
      const state = await api('state');
      return { workspace: state.workspace, actor: state.accounts[state.slot].id };
    });
    const { workspace, actor } = scope;
    const workflow = randomUUID();
    const main = randomUUID();
    const cancelled = randomUUID();
    const evidence = [];
    const fromBrowser = (path, body) => page.evaluate(async ([path, body]) => {
      try { return { status: 200, body: await api(path, body) }; }
      catch (error) { return { status: error.status ?? 0, body: { error: error.message } }; }
    }, [path, body]);
    const web = async (path, body, status = 200) =>
      expect(await fromBrowser(path, body), status, 'browser ' + path + ' ' + (body?.action ?? ''));
    const direct = async (member, path, body, status = 200) =>
      expect(await member.call(path, body, { remote: false }), status, 'HTTP ' + path + ' ' + (body?.action ?? ''));
    const member = host.client();
    const bystander = host.client();
    for (const [username, client] of [['fixture-member', member], ['fixture-other', bystander]]) {
      const { code } = await web('invite', { label: username });
      await direct(client, 'join', { code, username, name: username, password: 'Fictional run fixture phrase 77' });
    }
    await page.reload();
    await page.waitForSelector('header');
    await synced(page);
    const ids = { [main]: 'run', [cancelled]: 'cancelled', [workflow]: 'workflow',
      [workspace]: 'workspace', [actor]: 'owner', [member.session.actor]: 'member', [bystander.session.actor]: 'other' };
    function stamp(value) {
      assert.ok(Number.isSafeInteger(value) && value > 0);
      return 'clock';
    }
    function compare(value) {
      return JSON.parse(JSON.stringify(value, (key, value) => {
        if (typeof value === 'string' && ids[value]) return ids[value];
        if (['at', 'due', 'started', 'updated', 'checkAfter'].includes(key)) return stamp(value);
        if (key === 'detail' && value.startsWith('Wait until ')) {
          assert.ok(Number.isFinite(Date.parse(value.slice('Wait until '.length))));
          return 'Wait until clock';
        }
        return value;
      }));
    }
    async function publish(definition, initial) {
      await page.evaluate(({ workflow, definition, initial }) => {
        if (initial) db.workflows = [{ id: workflow, archived: false, editions: [definition] }];
        else db.workflows.find(row => row.id === workflow).editions.push(definition);
        commit();
      }, { workflow, definition, initial });
      await synced(page);
      const state = await web('state');
      const stored = state.shared.workflows.find(item => item.id === workflow);
      assert.deepEqual(stored.editions.at(-1), definition);
      evidence.push({ edition: compare(stored) });
    }
    await publish(edition, true);
    const run = {
      action: 'schedule', workspace, id: main, workflow, edition: 1,
      due: Date.now() + 5000, project: 0, approver: actor,
      event: { title: result, units: 0, ready: true },
    };
    const read = client => direct(client, 'workflow/runs', { action: 'list', workspace, workflow });
    const schedule = await direct(member, 'workflow/runs', run);
    assert.equal(schedule.status, 'scheduled');
    assert.equal(schedule.revision, 1);
    assert.deepEqual(await direct(member, 'workflow/runs', run), schedule);
    const collision = await direct(member, 'workflow/runs', { ...run, due: run.due + 1 }, 409);
    assert.match(collision.error, /already in use/);
    assert.deepEqual(await read(bystander), []);
    evidence.push({ scheduled: compare(schedule), duplicate: 'same reply', collision });
    await publish({ ...edition, name: label + ' revised', edition: 2 }, false);
    const oldEdition = await direct(member, 'workflow/runs', { ...run, id: randomUUID() }, 409);
    assert.match(oldEdition.error, /saved edition changed/i);
    evidence.push({ oldEdition });
    async function restartAfter(due) {
      await host.stop();
      await pause(Math.max(0, due - Date.now()) + 20);
      await host.start({ teamMode: false });
    }
    const waitFor = async status => {
      const end = Date.now() + 20_000;
      do {
        const row = (await read(member)).find(row => row.id === main);
        if (row?.status === status) return row;
        await pause(550);
      } while (Date.now() < end);
      assert.fail('Workflow did not reach ' + status + ' after restart');
    };
    await restartAfter(run.due);
    const waiting = await waitFor('wait');
    assert.equal(waiting.definition.edition, 1);
    assert.equal(waiting.run.due - waiting.run.started, 2000);
    assert.ok(waiting.run.started >= run.due);
    evidence.push({ resumed: compare(waiting) });
    await restartAfter(waiting.run.due);
    const approval = await waitFor('approval');
    assert.equal(approval.definition.edition, 1);
    const action = { action: 'approve', workspace, id: main, revision: approval.revision };
    const denied = await direct(member, 'workflow/runs', action, 403);
    assert.match(denied.error, /assigned owner or admin/);
    const missing = await direct(bystander, 'workflow/runs', action, 404);
    const stale = await direct(member, 'workflow/runs', { ...action, revision: waiting.revision }, 409);
    await page.goto(host.origin + '/#library/workflows/' + workflow);
    await page.waitForSelector('header');
    const pending = page.getByText(label + ' · Edition 1 · approval', { exact: true });
    await pending.waitFor();
    await pending.click();
    const recorded = page.waitForResponse(response => {
      return new URL(response.url()).pathname === '/api/workflow/runs'
        && response.request().postDataJSON()?.action === 'approve';
    });
    await page.getByRole('button', { name: 'Approve step', exact: true }).click();
    const approvalResponse = await recorded;
    assert.equal(approvalResponse.status(), 200);
    const completed = await approvalResponse.json();
    assert.equal(completed.run.result, result);
    assert.deepEqual(completed.run.trace.map(item => item.step), [0, 1, 1, 2]);
    const done = page.getByText(label + ' · Edition 1 · complete', { exact: true });
    await done.waitFor();
    await done.click();
    await page.getByText('3. Confirmed · ' + result, { exact: true }).waitFor();
    const replayDenied = await web('workflow/runs', action, 409);
    assert.match(replayDenied.error, /run changed/);
    evidence.push({ approval: compare(approval), denied, missing, stale, completed: compare(completed), replayDenied });
    const future = { ...run, id: cancelled, due: Date.now() + 30_000, edition: 2 };
    const second = await direct(member, 'workflow/runs', future);
    const undo = { action: 'cancel', workspace, id: cancelled, revision: second.revision };
    await direct(bystander, 'workflow/runs', undo, 404);
    const removed = await direct(member, 'workflow/runs', undo);
    assert.equal(removed.status, 'cancelled');
    assert.equal(removed.definition.edition, 2);
    await host.stop();
    await host.start({ teamMode: false });
    const final = await read(member);
    assert.equal(final.length, 2);
    assert.deepEqual(final.find(row => row.id === main), completed);
    assert.deepEqual(final.find(row => row.id === cancelled), removed);
    assert.equal(completed.events.filter(item => item.action === 'approve').length, 1);
    assert.equal(completed.events.at(-1).actor, actor);
    assert.deepEqual(await read(bystander), []);
    assert.deepEqual(pageErrors, []);
    evidence.push({ cancellation: compare(removed), history: final.map(compare) });
    return evidence;
  } finally {
    await context.close();
    await host.stop();
  }
}

const root = await mkdtemp(join(tmpdir(), 'vk-rust-workflows-'));
const browser = await launch();
try {
  const reference = await capture(browser, root, 'reference');
  if (binary === '--reference') {
    console.log(JSON.stringify({ reference }, null, 2));
  } else {
    const native = await capture(browser, root, 'native', binary);
    assert.deepEqual(native, reference, 'Workflow protocol evidence differs across engines');
    console.log(JSON.stringify({ matched: true, evidence: reference }, null, 2));
  }
} finally {
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
