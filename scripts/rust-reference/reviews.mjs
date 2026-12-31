// Compare independent decisions over the existing public client protocol.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join, isAbsolute } from 'node:path';
import { start, credentials } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';
import { validRound } from '../../standalone/review-rounds.js';

import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../../standalone', import.meta.url)));
const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
const starting = {
  recommendation: 'Choose A',
  alternative: 'Try B',
  evidence: 'Ledger',
  reconsider: 'Next count',
};
const result = [
  {
    check: 'task-0',
    finding: 'supported',
    location: 'Offer',
    observation: 'USD shown',
    evidence: 'Price sheet',
  },
];

async function exercise(native) {
  if (native) process.env.VERITAS_TEST_NATIVE = binary;
  else delete process.env.VERITAS_TEST_NATIVE;
  const host = await start();
  try {
    const [author, lead, ...peers] = Array.from({ length: 5 }, () => client(host));
    await author('setup', credentials);
    for (const [i, person] of [lead, ...peers].entries()) {
      const username = 'peer' + i;
      const { code } = await author('invite', { label: username });
      await person('join', { ...credentials, code, username, name: username });
    }
    const state = await author('state');
    const task = {
      id: 1,
      title: 'Pricing',
      p: 0,
      type: 0,
      owner: 0,
      reviewer: 1,
      s: 0,
      date: '',
      minutes: 0,
      bin: '',
      checks: [['Currency', true]],
      events: [],
      output: 'USD 10 monthly',
    };
    await author('save', {
      ...state,
      name: credentials.name,
      data: {
        ...state.prefs,
        projects: ['Launch'],
        types: ['Content'],
        messages: [],
        templates: [],
        tasks: [task],
      },
    });
    const { revision, workspace, accounts } = await lead('state');
    const ids = accounts.map((a) => a.id);
    const call = (user, command, body = {}, status = 200) =>
      user('reviews', { workspace, apiVersion: 1, task: 1, command, ...body }, status);
    const open = {
      mode: 'choice',
      revision,
      previous: null,
      question: 'Which offer?',
      deadline: Date.now() + 120000,
      starting,
      seats: ids.slice(2),
    };
    await call(lead, 'open', { ...open, seats: [ids[2], ids[2], ids[4]] }, 409);
    const { id: choice } = await call(lead, 'open', open);
    await call(peers[0], 'submit', { id: choice, body: starting });
    await host.restart();
    assert.deepEqual((await call(lead, 'read')).replies, {});
    assert.equal((await call(peers[1], 'inbox')).entries[0].action, 'Respond');
    for (const peer of peers.slice(1)) await call(peer, 'submit', { id: choice, body: starting });
    await call(lead, 'choose', { id: choice, reason: 'Counted all three' });
    const first = await call(lead, 'read');
    const { id } = await call(lead, 'open', {
      ...open,
      mode: 'result',
      previous: choice,
      question: 'Check price',
      seats: ids.slice(1, 3),
    });
    const prior = await author('state');
    const bypass = await author(
      'save',
      {
        ...prior,
        name: credentials.name,
        data: { ...prior.shared, ...prior.prefs, tasks: [{ ...prior.shared.tasks[0], s: 3 }] },
      },
      409
    );
    assert.match(bypass.error, /independent review/);
    const path = join(host.dir, native ? 'veritas-rust.sqlite' : 'private-reviews.sqlite');
    const lock = new DatabaseSync(path);
    try {
      lock.exec('BEGIN IMMEDIATE');
      assert.match(
        (await call(lead, 'draft', { id, text: 'Not saved', version: 0 }, 503)).error,
        /busy.*try again/
      );
    } finally {
      lock.close();
    }
    assert.equal((await call(lead, 'read')).draft, undefined);
    await call(lead, 'draft', { id, text: 'Private draft', version: 0 });
    const receipt = await call(peers[0], 'submit', { id, body: result });
    await host.restart();
    assert.equal((await call(lead, 'read')).draft.text, 'Private draft');
    assert.equal((await call(peers[0], 'read')).draft, undefined);
    assert.deepEqual(await call(peers[0], 'submit', { id, body: result }), receipt);
    await call(lead, 'submit', { id, body: result });
    const race = await Promise.all(
      ['approve', 'return'].map((action) => call(lead, action, { id, reason: action }, [200, 409]))
    );
    assert.deepEqual(race.sort(), [200, 409]);
    const final = await call(lead, 'read');
    await host.restart();
    assert.deepEqual(await call(lead, 'read'), final);
    assert.deepEqual((await call(lead, 'read', { id: choice })).decision, first.decision);
    assert.deepEqual(await call(author, 'history'), []);
    const history = await call(lead, 'history');
    assert.deepEqual(
      history.map((r) => r.id),
      [id, choice]
    );
    assert.deepEqual(await call(lead, 'history', { before: history[0].seq }), history.slice(1));
    assert.equal((await author('state')).revision, revision);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare(native ? 'SELECT * FROM preview_rounds' : 'SELECT * FROM rounds')
        .all();
      assert.equal(rows.length, 2);
      for (const row of rows) assert.ok(validRound(row, new Set(ids)), JSON.parse(row.data).mode);
    } finally {
      db.close();
    }
    return {
      choice: first.decision.action,
      votes: Object.keys(first.replies).length,
      result: final.received,
      history: history.map((r) => r.question),
      race,
    };
  } finally {
    await host.close();
  }
}
const expected = await exercise(false);
assert.deepEqual(await exercise(true), expected);
console.log(JSON.stringify(expected));
