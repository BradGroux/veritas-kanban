import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserWork } from '../browser-work.js';
import { launch } from './support.js';
test('two local applications require separate consent and resume a lost reply without another write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vk-browser-')),
    file = join(dir, 'state.sqlite'),
    browser = await launch();
  const sites = ['http://127.0.0.1:9011', 'http://127.0.0.1:9012'];
  const plan = {
    id: crypto.randomUUID(),
    sites,
    steps: [
      { site: sites[0], control: 'Save brief', expected: 'Brief saved' },
      { site: sites[1], control: 'Send to review', expected: 'Submission 123 received' },
    ],
  };
  const pages = new Map([
    [sites[0], '<button onclick="document.body.innerText=\'Brief saved\'">Save brief</button>'],
    [sites[1], '<button>Send to review</button>'],
  ]);
  const receipts=[];
  const instrumented={async newContext(options){
    const context=await browser.newContext(options);
    await context.exposeFunction('submitFixture',()=>receipts.push('Submission 123 received'));
    return context;
  }};
  const open = () => browserWork(instrumented, file, (key) => pages.get(key));
  let runner = open();
  t.after(async () => {
    runner.close();
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(runner.run({ ...plan, sites: [sites[0]] }), /allowed sites/);
  const preview = await runner.run(plan);
  assert.equal(preview.status, 'confirm');
  assert.equal(preview.remaining.length, 2);
  assert.equal((await runner.run(plan, preview.key)).status, 'verified');
  const next = await runner.run(plan, preview.key);
  assert.equal(next.status, 'confirm');
  pages.set(sites[1], '<button>Submit for review</button>');
  await assert.rejects(runner.run(plan, next.key), /changed control/);
  pages.set(sites[1], '<input type=password value="private-phrase">');
  await assert.rejects(runner.run(plan), /sign-in/);
  pages.set(sites[1], '<h1>Review</h1><button onclick="submitFixture()">Send to review</button>');
  const revised = await runner.run(plan, next.key);
  assert.equal(revised.status, 'confirm');
  assert.equal((await runner.run(plan, revised.key)).status, 'uncertain');
  runner.close();
  runner = open();
  assert.equal((await runner.run(plan, revised.key)).status, 'uncertain');
  assert.deepEqual(receipts,['Submission 123 received']);
  pages.set(sites[1], '<p>'+receipts[0]+'</p>');
  assert.deepEqual(await runner.run(plan), { status: 'complete', completed: 2 });
  assert.deepEqual(await runner.run(plan, revised.key), { status: 'complete', completed: 2 });
  assert.equal(receipts.length,1);
  assert.ok(!readFileSync(file).includes('private-phrase'));
});
