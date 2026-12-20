const { URL } = require('node:url');
const console = require('node:console');
const assert = require('node:assert/strict'),
  { browserApi, createCapacityClients } = require('./team-capacity.cjs');
module.exports.runReview = async (fixture) => {
  const [owner, reviewer] = await createCapacityClients(fixture, { count: 2, reviewers: 1 });
  assert.notEqual(owner.ctx, reviewer.ctx);
  const start = Date.now(),
    log = (s) => console.log(Date.now() - start, s);
  const title = 'Verify volunteer opening hours';
  const create = await browserApi(owner, '/api/tasks', {
    method: 'POST',
    data: {
      title,
      status: 'in-progress',
      description: 'Check opening hours for Saturday.',
      assignment: {
        workspaceId: 'local',
        workspaceCreatedAt: owner.workspaceCreatedAt,
        reviewerId: reviewer.id,
      },
    },
  });
  assert.equal(create.status, 201);
  log('Owner created assigned task');
  const url = '/api/tasks/' + create.body.id;
  async function open(client) {
    const p = client.page;
    await p.goto(fixture.origin);
    await p.getByRole('button', { name: 'Session menu' }).first().waitFor();
    await p.keyboard.press('Control+k');
    await p.getByRole('textbox', { name: 'Search commands' }).fill(title);
    await p.locator('[data-command-id="task-' + create.body.id + '"]').click();
    const panel = p.getByTestId('task-detail-panel');
    await panel.getByRole('button', { name: 'Plan', exact: true }).click();
    return panel;
  }
  async function decide(button, note) {
    const panel = await open(reviewer);
    await panel.getByLabel('Review note', { exact: true }).fill(note);
    const response = reviewer.page.waitForResponse(
      (r) => new URL(r.url()).pathname === url + '/human-review' && r.request().method() === 'POST'
    );
    await panel.getByRole('button', { name: button, exact: true }).click();
    assert((await response).ok());
    log(button);
  }
  const request = 'Please include the opening time.';
  const approved = '9 am verified for Saturday.';
  await decide('Request changes', request);
  const panel = await open(owner);
  await panel.getByText(request, { exact: true }).filter({ visible: true }).first().waitFor();
  log('Owner saw request');
  assert.equal(await panel.getByRole('button', { name: 'Approve work' }).count(), 0);
  const update = async (data) => {
    const current = await browserApi(owner, url);
    assert.equal(current.status, 200);
    const saved = await browserApi(owner, url, {
      method: 'PATCH',
      headers: { 'If-Match': String(current.body.revision) },
      data,
    });
    assert.equal(saved.status, 200);
    return saved.body;
  };
  const revised = await update({ description: 'The library opens at 9 am on Saturday.' });
  assert(!revised.review);
  log('Owner revised work');
  await decide('Approve work', approved);
  const checked = (await browserApi(owner, url)).body;
  assert.equal(checked.review.decision, 'approved');
  assert.equal(checked.review.human.reviewerId, reviewer.id);
  assert.equal(checked.reviewHistory.at(-1).reviewedRevision, revised.revision);
  const finished = await update({ status: 'done' });
  assert.equal(finished.status, 'done');
  assert(finished.reviewHistory.some((e) => e.summary === request));
  assert(finished.reviewHistory.some((e) => e.summary === approved));
  for (const client of [owner, reviewer]) {
    const workspace = await open(client);
    await workspace.getByRole('link', { name: /^View decision on revision / }).click();
    await workspace
      .getByText(approved, { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    assert.equal(await workspace.getByText('Awaiting human review').count(), 0);
    log(client.role + ' recovered the decision');
  }
  assert.deepEqual(owner.failures, []);
  assert.deepEqual(reviewer.failures, []);
  log('Two signed-in contexts passed');
};
