import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { validRound } from '../review-rounds.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { digest, token } from '../store.js';
import { client } from './round-client.js';
import { start, credentials, launch } from './support.js';
test('two independent local clients pull only their invitation and resume after restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-reviewer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'profiles.json');
  const s = await start({ VERITAS_REVIEWERS: path });
  t.after(() => s.close());
  const author = client(s),
    human = client(s);
  await author('setup', credentials);
  const { code } = await author('invite', { label: 'Alex' });
  await human('join', { ...credentials, code, username: 'alex', name: 'Alex' });
  const invitation = await author('invite', { label: 'Jules' });
  await client(s)('join', { ...credentials, code: invitation.code, username: 'jules', name: 'Jules' });
  const state = await author('state');
  const local = new DatabaseSync(join(s.dir, process.env.VERITAS_TEST_NATIVE ? 'veritas-rust.sqlite' : 'veritas.sqlite'), { readOnly: true });
  let workspace;
  try {
    workspace = local.prepare(process.env.VERITAS_TEST_NATIVE ? 'SELECT id FROM preview_workspace' : 'SELECT id FROM installation').get().id;
  } finally {
    local.close();
  }
  assert.equal(workspace, state.workspace);
  const task = {
    id: 1,
    p: 0,
    s: 1,
    owner: 0,
    reviewer: 1,
    type: 0,
    date: '',
    minutes: 0,
    bin: '',
    title: 'Pricing',
    desc: 'Do not share this',
    output: '10 monthly',
    events: [],
    checks: [['Currency', true]],
  };
  await author('save', {
    ...state,
    data: {
      ...state.prefs,
      projects: ['Trial'],
      types: ['Content'],
      messages: [],
      templates: [],
      tasks: [task],
    },
    name: credentials.name,
  });
  const keys = [token(), token()];
  const reviewers = keys.map((key, i) => ({
    keyHash: digest(key),
    expires: Date.now() + 120000,
    evidence: 'Synthetic local protocol test',
    profile: {
      id: i ? 'custom' : 'constructor',
      identity: 'fixture' + i,
      provider: 'Fixture ' + i,
      model: 'offline',
      ...(i ? {estimateCents:7} : {}),
      operator: null,
      path: 'local',
      version: '1',
      role: 'reviewer',
      qualified: true,
    },
  }));
  const set = (list) =>
    writeFileSync(path, JSON.stringify({ workspace, version: 1, reviewers: list }));
  const call = (command, opts = {}) =>
    human('reviews', { workspace, apiVersion: 1, task: 1, command, ...opts });
  assert.deepEqual((await call('read')).profiles, []);
  set([reviewers[0], reviewers[0]]);
  assert.deepEqual((await call('read')).profiles, []);
  const pendingKey = token();
  // Fictional registry rows only. No live provider is configured.
  const untested = ['Meta Muse', 'Grok Bot', 'Grok Build', 'Claude Code', 'ChatGPT', 'Codex', 'Pi'];
  const pending = untested.map((provider, index) => ({
    ...reviewers[0], keyHash: digest(index ? token() : pendingKey),
    profile: { ...reviewers[0].profile, qualified: false, provider, version: 'trial',
      identity: 'waiting-' + index, id: 'pending-' + index },
  }));
  const roster = [...reviewers, ...pending];
  set(roster);
  const setup = await call('read');
  assert.deepEqual(setup.unverifiedReviewers, pending.map(row => row.profile.id));
  assert.deepEqual(setup.unverifiedLabels, Object.fromEntries(untested.map((name, i) =>
    ['pending-' + i, name + ' · trial'])));
  assert.equal((await author('reviews', { workspace, apiVersion: 1, task: 1, command: 'read' })).unverifiedLabels, undefined);
  const ids = (await call('read')).profiles.map((p) => p.id);
  assert.equal(ids.length, 2);
  const { revision } = await human('state');
  const proposed = {
    mode: 'advice',
    previous: null,
    revision,
    deadline: Date.now() + 60000,
    question: 'Is the currency clear?',
    seats: [],
    panel: { ids, minimum: 2, required: ids, diversity: 'identity' },
  };
  const preview=await call('preview',proposed);
  assert.equal(preview.output,task.output);
  assert.equal((await call('read')).current,null);
  const stale=(change)=>human('reviews',{workspace,apiVersion:1,task:1,command:'open',...proposed,consent:preview.consent,...change},409);
  await stale({consent:undefined});
  await stale({question:'Changed?'});
  await stale({panel:{...proposed.panel,omitResult:true}});
  set([{...reviewers[0],profile:{...reviewers[0].profile,model:'Changed'}},reviewers[1]]);
  await stale({});
  set(roster);
  let round;
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  await page.goto(s.url);
  await page.fill('[name=username]', 'alex');
  await page.fill('[name=password]', credentials.password);
  await page.click('.gate .primary');
  await page.waitForSelector('header');
  for (const dark of [false, true]) {
    // Changing a profile used by a previous round would invalidate that round.
    const mixedRoster = [...roster, {
      ...reviewers[0], keyHash: digest(token()),
      profile: { ...reviewers[0].profile, id: 'mixed', identity: 'mixed-reviewer' },
    }];
    set(mixedRoster);
    await page.setViewportSize({ width: dark ? 390 : 1180, height: 820 });
    await page.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
      openTask(1);
      switchSection('Results');
    }, dark);
    const panel = page.locator('vk-rounds');
    await panel.getByRole('button', { name: 'Review rounds', exact: true }).press('Enter');
    const press=name=>panel.getByRole('button',{name,exact:true}).press('Enter');
    const unverified = panel.getByText('Unverified reviewers · 7', { exact: true });
    const checkUnavailable = async () => {
      await unverified.press('Enter');
      const list = unverified.locator('..');
      assert.equal(await list.locator('li').count(), 7);
      for (const [i, name] of untested.entries())
        await list.getByText(name + ' · trial · pending-' + i, { exact: true }).waitFor();
      assert.doesNotMatch(await list.innerText(), /waiting-|Synthetic local/);
      assert.equal(await panel.locator('[name^="agent-pending"]').count(), 0);
      await unverified.press('Enter');
    };
    await checkUnavailable();
    await press('Check a result');
    await panel.locator('[name=question]').fill(proposed.question);
    await panel.locator('[name=seat0]').selectOption({label:'Alex · alex'});
    await panel.locator('[name=seat1]').selectOption({label:'Jules · jules'});
    await panel.getByText('Invite agents',{exact:true}).press('Enter');
    const pick = panel.locator('[name="agent-mixed"]');
    const minimum = panel.locator('[name=minimum]');
    await pick.selectOption('optional');
    await minimum.fill('0');
    await pick.selectOption('');
    await panel.locator('[name=deadline]').fill('2099-04-05T10:00');
    assert.equal(await panel.locator('form').evaluate(form => form.checkValidity()), true);
    await panel.getByRole('button', { name: 'Start round', exact: true }).waitFor();
    await pick.selectOption('optional');
    assert.equal(await minimum.inputValue(), '0');
    await minimum.fill('1');
    await press('Preview invitation');
    const mixed = panel.locator('[data-invitation]');
    await mixed.getByText('Required reviewers', {exact:true}).waitFor();
    for (const person of ['Alex · alex', 'Jules · jules'])
      await mixed.getByText(person, {exact:true}).waitFor();
    await mixed.getByText(/Required reply/).waitFor();
    const changed = mixedRoster.map(row => row.profile.id === 'mixed'
      ? { ...row, profile: { ...row.profile, model: 'Changed model' } } : row);
    set(changed);
    await press('Start round');
    await panel.locator('[role=status]').filter({ hasText: /The review changed/ }).waitFor({ timeout: 4000 });
    assert.equal(await mixed.locator('[data-review=confirmInvitation]').isDisabled(), true);
    assert.equal(await mixed.locator('[data-review=editInvitation]:focus').count(), 1);
    assert.equal((await call('read')).current, round ?? null);
    await page.keyboard.press('Enter');
    assert.equal(await panel.locator('[name=question]').inputValue(), proposed.question);
    assert.equal(await pick.inputValue(), 'optional');
    await press('Preview invitation');
    await mixed.getByText(/Changed model/).waitFor();
    set(roster);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await press('Cancel');
    await press('Ask agents for advice');
    await checkUnavailable();
    await panel.locator('[name=question]').fill(proposed.question);
    for(const id of ids) await panel.locator('[name="agent-'+id+'"]').selectOption('required');
    // Both replies are required even when the owner leaves the minimum at one.
    assert.equal(await panel.locator('[name=minimum]').inputValue(), '1');
    await panel.locator('[name=deadline]').fill('2099-04-05T10:00');
    await press('Preview invitation');
    const invite=panel.locator('[data-invitation]');
    await invite.waitFor();
    const shown=await invite.innerText();
    assert.ok(shown.includes('The work product is excluded.'));
    assert.ok(shown.includes('Minimum agent replies · 2'));
    assert.ok(shown.includes('Each agent needs a different identity.'));
    assert.ok(shown.includes('Decision owner · Alex · alex'));
    assert.equal(shown.match(/Required reply/g)?.length, 2);
    assert.doesNotMatch(shown, /pending-|Required reviewers/);
    assert.ok(!shown.includes(task.output));
    for(const value of ['Currency','Fixture 0','Fixture 1',proposed.question]) assert.ok(shown.includes(value),value);
    assert.ok(!shown.includes(task.desc));
    assert.equal(shown.match(/Shared model/g)?.length,2);
    assert.equal(shown.match(/Unknown operator/g)?.length,2);
    for (const {profile} of reviewers) {
      const row=invite.locator('li').filter({hasText:profile.identity});
      for (const key of ['provider','identity','model','path','version'])
        assert.ok((await row.innerText()).includes(profile[key]));
    }
    assert.match(shown,/Identity fixture0 · Via local/);
    assert.match(shown,/Shared model offline/);
    assert.match(shown,/Estimate unknown/);
    assert.match(shown,/Estimate 7 cents/);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await press('Edit invitation');
    assert.equal(await panel.locator('[name=question]').inputValue(),proposed.question);
    const include = panel.getByLabel('Include the work product');
    await include.check();
    await press('Preview invitation');
    await invite.getByText(task.output, {exact:true}).waitFor();
    await press('Edit invitation');
    await include.uncheck();
    await press('Preview invitation');
    await invite.waitFor();
    const before=await call('read');
    assert.equal(before.current,round??null);
    if(dark)await press('Cancel');
    else await press('Start round');
    await panel.getByText('Reviewer connection details', { exact: true }).press('Enter');
    await checkUnavailable();
    const opened=await call('read');
    assert.equal(opened.mode,'advice');
    assert.equal(opened.invitations,undefined);
    if(dark)assert.equal(opened.id,round);
    round=opened.id;
    const text = await panel.innerText();
    assert.ok(text.includes(round) && text.includes(workspace));
    assert.ok(!text.includes('0 of 0'));
    assert.equal(opened.panel.minimum, 1);
    assert.equal(opened.panel.required.length, 2);
    assert.match(text, /Minimum agent replies · 2/);
    assert.match(text, /Replies that count · 0/);
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }


  const pull = async (key, reply, status = 200, endpoint = 'connections/reviewer') => {
    const res = await fetch(s.url + '/api/' + endpoint, {
      method: 'POST',
      headers: { origin: s.url, 'content-type': 'application/json', 'x-veritas-reviewer': key },
      body: JSON.stringify({
        workspace,
        version: 1,
        task: 1,
        round,
        command: reply ? 'submit' : 'read',
        reply,
      }),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error);
    return result;
  };
  await pull(token(), undefined, 403);
  await pull(pendingKey, undefined, 403);
  await pull(keys[0], undefined, 403, 'save');
  const [first, second] = await Promise.all(keys.map((k) => pull(k)));
  for (const packet of [first,second]) {
    assert.equal(packet.output,'');
    assert.ok(!JSON.stringify(packet).includes(task.output));
  }
  async function external(reply) {
    const args = [
      '-I',
      '../docs/v7/examples/pull-review.py',
      new URL(s.url).port,
      workspace,
      '1',
      round,
    ];
    if (reply) args.push('--reply', '-');
    const proc = spawn('python3', args, { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    proc.stdout.on('data', (buf) => (out += buf));
    proc.stdin.end(keys[0] + '\n' + (reply ? JSON.stringify(reply) : ''));
    assert.equal((await once(proc, 'close'))[0], 0);
    return JSON.parse(out);
  }
  assert.deepEqual(await external(), first);
  const cli=spawn(process.execPath,['vk.js','api','connections/reviewer','--stdin'],{
    env:{PATH:process.env.PATH,PORT:new URL(s.url).port}
  });
  let output='';
  cli.stdout.on('data',b=>output+=b);
  cli.stdin.end(JSON.stringify({code:keys[0],request:{workspace,task:1,version:1,round,command:'read'}}));
  assert.equal((await once(cli,'close'))[0],0);
  assert.deepEqual(JSON.parse(output),first);
  assert.notEqual(first.attempt, second.attempt);
  assert.ok(!JSON.stringify(first).includes(task.desc));
  const reply = {
    attempt: first.attempt,
    revision: first.revision,
    body: [
      {
        check: first.checks[0].key,
        finding: 'concern',
        location: 'Offer',
        observation: 'No currency',
        evidence: '10 monthly',
        uncertainty: 'Low',
        suggestion: 'Add USD',
      },
    ],
    elapsedMs: 5,
    usage: null,
    actualCents: null,
  };
  await pull(keys[1], reply, 409);
  const receipt = await external(reply);
  const waiting = await call('read');
  assert.equal(waiting.agentReplies, undefined);
  assert.equal(waiting.closed, null);
  assert.equal(waiting.agentProgress.received, 1);
  assert.equal(waiting.agentProgress.met, false);
  await s.restart();
  assert.deepEqual(await pull(keys[0], reply), receipt);
  await pull(keys[1], { ...reply, attempt: second.attempt, actualCents:0 });
  const final = await call('read');
  assert.equal(final.agentProgress.received, 2);
  assert.equal(final.closed, 'collected');
  await page.reload();
  await page.waitForSelector('header');
  await page.evaluate(()=>{openTask(1);switchSection('Results')});
  const panel=page.locator('vk-rounds');
  await panel.getByRole('button',{name:'Review rounds', exact:true}).press('Enter');
  await panel.getByText('fixture1',{exact:true}).press('Enter');
  await panel.getByText('fixture0',{exact:true}).press('Enter');
  const evidence=await panel.innerText();
  assert.match(evidence, /Minimum agent replies · 2/);
  assert.match(evidence, /Replies that count · 2/);
  for(const value of [first.question, first.checks[0].title, 'Offer', 'No currency', '10 monthly',
      'Estimate unknown', 'Estimate 7 cents','Reported cost 0 cents','Reported cost unknown', first.attempt,second.attempt,first.revision])assert.ok(evidence.includes(value),value);
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth));
  const db = new DatabaseSync(join(s.dir, process.env.VERITAS_TEST_NATIVE ? 'veritas-rust.sqlite' : 'private-reviews.sqlite'), { readOnly: true });
  const row = db.prepare(process.env.VERITAS_TEST_NATIVE ? 'SELECT * FROM preview_rounds WHERE id=?' : 'SELECT * FROM rounds WHERE id=?').get(round);
  db.close();
  const people = new Set((await human('state')).accounts.map((p) => p.id));
  assert.ok(validRound(row, people));
  const altered = JSON.parse(row.data);
  altered.invitations.custom = altered.invitations.constructor;
  assert.equal(validRound({ ...row, data: JSON.stringify(altered) }, people), false);
  assert.equal(final.agentReplies.constructor.body[0].finding, 'concern');
  set([]);
  await pull(keys[0], reply, 403);
  const after=await call('read');
  assert.equal(after.stale,true);
  assert.deepEqual(after.agentReplies,final.agentReplies);
  assert.deepEqual(after.concerns,final.concerns);
  await page.reload();
  await page.waitForSelector('header');
  await page.evaluate(()=>{openTask(1);switchSection('Results')});
  await panel.getByRole('button',{name:'Review rounds',exact:true}).press('Enter');
  await panel.getByText(/An agent changed or is unavailable/).waitFor();
  assert.equal(await panel.getByText(/The work changed/).count(),0);
  assert.equal(await panel.getByRole('button',{name:'Ask agents for advice'}).count(),0);
  await page.close();
});

test('operator holds survive restart, new keys and aliases without disabling unrelated reviewers', async t => {
  const { reviewerHost } = await import('../reviewer-host.js');
  const dir = mkdtempSync(join(tmpdir(), 'held-reviewer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'profiles.json');
  const workspace = crypto.randomUUID();
  const reviewers = ['example', 'renamed', 'other'].map((provider, index) => ({
    keyHash: digest('new-key-' + index), evidence: 'Local protocol test', expires: Date.now()+60000,
    profile: { id: 'new-' + index, identity: 'id-' + index, provider, model: null, operator: null,
      path: 'local', version: '2', role: 'reviewer', qualified: true },
  }));
  const config = { workspace, version: 1, reviewers };
  const host = reviewerHost(path);
  writeFileSync(path, JSON.stringify(config));
  assert.equal(host.profiles(workspace).length, 3);
  writeFileSync(path, JSON.stringify({ ...config, holds: [{provider:'EXAMPLE', identity:'id-1'}] }));
  const store = { workspace, exchangeReview: () => 'received' };
  for (const active of [host, reviewerHost(path)]) {
    assert.deepEqual(active.profiles(workspace).map(p => p.qualified), [false,false,true]);
    for (const command of ['read','submit']) {
      const req = { workspace, command, version:1, task:1, round:crypto.randomUUID(),
        ...(command === 'submit' ? {reply:{}} : {}) };
      for (const i of [0,1])
        assert.throws(() => active.handle(store, 'new-key-' + i, req), /Review unavailable/);
      assert.equal(active.handle(store, 'new-key-2', req), 'received');
    }
  }
});
