import assert from 'node:assert/strict';
import test from 'node:test';
import { client } from './round-client.js';
import { start, launch, credentials } from './support.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

async function setup(t) {
  const host = await start();
  t.after(() => host.close());
  const owner = client(host);
  await owner('setup', credentials);
  const people = [owner];
  for (const username of ['author', 'alex', 'drew']) {
    const { code } = await owner('invite', { label: username });
    const person = client(host);
    await person('join', { ...credentials, code, username, name: username });
    people.push(person);
  }
  const state = await owner('state');
  const data = {
    ...state.prefs,
    projects: ['Launch'],
    types: ['Content'],
    messages: [],
    templates: [],
    tasks: [1, 2, 3].map((id) => ({
      id,
      title: 'Pricing ' + id,
      p: 0,
      type: 0,
      owner: 1,
      reviewer: id === 2 ? 2 : 0,
      s: 0,
      date: '',
      minutes: 0,
      bin: '',
      checks: [['Currency', true]],
      events: [],
      output: id === 3 ? '' : '10 USD monthly',
    })),
  };
  await owner('save', { ...state, data, name: credentials.name });
  const { workspace, revision, accounts } = await owner('state');
  const control = (command, fields = {}, status = 200) =>
    owner('connections/owner', { workspace, version: 1, command, ...fields }, status);
  const round = (slot = 0, task = 1) =>
    people[slot]('reviews', { apiVersion: 1, workspace, command: 'read', task });
  const send = async (code, action, fields = {}, status = 200) => {
    const response = await fetch(host.url + '/api/connections/caller/v1/' + action, {
      method: 'POST',
      headers: { origin: host.url, 'content-type': 'application/json', 'x-veritas-caller': code },
      body: JSON.stringify({ workspace, ...fields }),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error ?? action);
    return result;
  };
  const proposal = (id = 1) => ({
    key: 'pricing-' + id,
    project: '0',
    fields: {
      task: String(id),
      revision: String(revision),
      question: 'Is the monthly price clear?',
    },
  });
  return { host, owner, accounts, revision, round, control, send, proposal };
}

test('quorum requests cannot set votes, replace a round or bypass the assigned reviewer', async (t) => {
  const { host, owner, accounts, revision, round, control, send, proposal } = await setup(t);
  const action = 'quorum.request';
  const policy = {
    caller: 'Sales app',
    project: '0',
    action,
    edition: '1',
    fields: ['revision', 'task', 'question'],
    maxRequests: 8,
    maxConcurrent: 1,
    maxMillis: 15000,
    maxCents: 0,
    expires: Date.now() + 180000,
    approval: true,
  };
  await control('create', { policy: { ...policy, approval: false } }, 400);
  const { grantId, code } = await control('create', { policy });
  await control('resume', { grantId });
  const propose = (input, status) => send(code, action, input, status);
  const seats = accounts.slice(2).map((a) => a.id);
  const selection = { seats, deadline: Date.now() + 3600000 };
  const accept = (job, quorum, status, reason = 'Check the quoted price') =>
    control('accept', { revision, job, grantId, quorum, reason }, status);
  for (const injection of [{ seats }, { mode: 'choice' }, { approve: true }, { deadline: 1 }])
    await propose({ ...proposal(), fields: { ...proposal().fields, ...injection } }, 400);
  for (const task of [2, 3]) {
    const { id: job } = await propose(proposal(task));
    await accept(job, selection, 409);
    assert.equal((await round(task === 2 ? 2 : 0, task)).current, null);
  }
  const pending = await propose(proposal());
  await control(
    'accept',
    {
      grantId,
      job: pending.id,
      revision: revision + 1,
      reason: 'Stale',
      quorum: selection,
    },
    409
  );
  const job = pending.id;
  assert.equal(pending.status, 'pending approval');
  assert.deepEqual(await propose(proposal()), pending);
  const preview = await control('preview', { grantId, job });
  assert.equal(preview.quorum.output, '10 USD monthly');
  assert.deepEqual(preview.quorum.checks, ['Currency']);
  assert.ok(!preview.quorum.choices.some((p) => p.id === accounts[1].id));
  await accept(job, { ...selection, seats: [seats[0], seats[0]] }, 409);
  await accept(job, { ...selection, seats: [accounts[1].id, seats[0]] }, 409);
  await accept(job, { ...selection, deadline: 1 }, 409);
  await accept(job, selection, 400, '');
  assert.equal((await round()).current, null);
  assert.equal((await send(code, 'status', { job })).status, 'pending approval');
  const opened = await accept(job, selection);
  assert.equal(opened.status, 'succeeded');
  assert.equal(opened.result, 'Review opened for VK-1');
  assert.deepEqual(await accept(job, selection), opened);
  assert.deepEqual(await propose(proposal()), opened);
  const duplicate = await propose({ ...proposal(), key: 'again' });
  await accept(duplicate.id, selection, 409);
  assert.doesNotMatch(JSON.stringify(opened), /monthly|seats|alex|drew/);
  const view = await round();
  assert.equal(view.id, job);
  assert.equal(view.received, 0);
  assert.equal(view.decision, undefined);
  assert.deepEqual(view.seats, seats);
  assert.equal((await round(2)).id, job);
  assert.equal((await round(3)).id, job);
  assert.equal((await owner('state')).revision, revision);

  // Restore a lost completion acknowledgement. Recovery must read the same
  // private round without reopening it or asking reviewers to answer twice.
  const db = new DatabaseSync(join(host.dir, 'connection-runs.sqlite'));
  try {
    db.prepare("UPDATE connection_jobs SET status='uncertain',result=NULL WHERE id=?").run(job);
  } finally {
    db.close();
  }
  const recovered = await control('reconcile', { grantId, job });
  assert.equal(recovered.status, 'succeeded');
  assert.equal(recovered.result, opened.result);
  assert.equal((await round()).id, job);
});

test('a person opens a quorum review from the connection in both themes', async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  for (const dark of [false, true])
    await t.test(dark ? 'dark' : 'light', async (t) => {
      const { host, accounts, round, send, proposal } = await setup(t);
      const page = await browser.newPage({ viewport: { width: dark ? 390 : 1200, height: 820 } });
      t.after(() => page.close());
      page.setDefaultTimeout(4500);
      await page.goto(host.url);
      await page.fill('[name=username]', credentials.username);
      await page.fill('[name=password]', credentials.password);
      await page.click('.gate .primary');
      await page.waitForSelector('header');
      await page.evaluate((dark) => {
        if (isDark(db) !== dark) action('theme');
        go('settings');
      }, dark);
      await page.getByRole('button', { name: 'Access', exact: true }).click();
      const panel = page.locator('vk-callers:not([data-inbox])');
      const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
      await press('View connections');
      await press('Connect an app');
      await panel.getByLabel('App name').fill('Sales app');
      await panel.getByLabel('Allow requests to').selectOption('quorum.request');
      await panel.getByText(/The app proposes a question/).waitFor();
      await press('Create connection');
      const code = await panel.getByLabel('Connection code').inputValue();
      await press('Done');
      await press('Resume connection');
      await panel.getByText('Sales app · active', { exact: true }).waitFor();
      const request = await send(code, 'quorum.request', proposal());
      await press('View requests');
      await press('Review request');
      await panel.getByText('Is the monthly price clear?').waitFor();
      await panel.getByText('Result and checks', { exact: true }).press('Enter');
      await panel.getByText('10 USD monthly').waitFor();
      const first = panel.getByLabel('First reviewer');
      const second = panel.getByLabel('Second reviewer');
      await first.selectOption(accounts[2].id);
      await second.selectOption(accounts[2].id);
      await panel.getByLabel(/Reason shared/).fill('Check the pricing before launch.');
      await press('Start round');
      await panel.getByText('Choose two different reviewers.').waitFor();
      await second.selectOption(accounts[3].id);
      await press('Start round');
      await panel.getByText('Choose a future deadline.').waitFor();
      const year = new Date().getFullYear() + 1;
      await panel.getByLabel('Reply by').fill(year + '-11-20T16:00');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await press('Start round');
      await panel.getByText('Review opened. Check responses in Results.').waitFor();
      assert.equal((await round()).received, 0);
      assert.equal((await send(code, 'status', { job: request.id })).status, 'succeeded');
    });
});
