import { trialStop } from './trial-stop.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
// Run from standalone/. This launcher never opens an existing browser profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { storage } from '../store.js';
import { start, synced } from './support.js';

const cases = JSON.parse(
  await readFile(new URL('../../docs/v7/planning/cases.json', import.meta.url))
);
const [mode, selection] = process.argv.slice(2);
const verify = mode === '--verify' || mode === '--verify-guide';
const guided = mode === '--guide' || mode === '--verify-guide';
const guide = await readFile(new URL('../../docs/v7/planning/terms.md', import.meta.url), 'utf8');
const glossary = guide
  .split('\n')
  .filter((line) => line.startsWith('| ['))
  .map((line) => {
    const [, , term, definition] = line.split('|');
    return term.trim() + '\n' + definition.trim();
  })
  .join('\n\n');
assert.equal(glossary.split('\n\n').length, 6);
assert.deepEqual(
  cases.map((c) => c.id),
  ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']
);
if (!verify && (!(guided || mode === '--baseline') || !cases.some((c) => c.id === selection)))
  throw Error('Choose --baseline T1 through T6, --guide T1 through T6, or --verify.');
const roles = ['Owner', 'Contributor', 'Engineering', 'Reviewer', 'Observer'];
const browser = await chromium.launch({ channel: 'chrome', headless: verify });
const input = verify ? null : createInterface({ input: process.stdin, output: process.stdout });
async function bytes(dir) {
  let n = 0;
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const path = dir + '/' + file.name;
    n += file.isDirectory() ? await bytes(path) : (await stat(path)).size;
  }
  return n;
}
async function run(c) {
  const host = await start();
  const contexts = [];
  const personal = c.id === 'T6';
  const pages = [];
  const includeGuide = guided && !personal;
  const description = [c.goal, ...c.records];
  if (includeGuide) description.push('Terms for this task · Library → References → Planning guide');
  const desc = description.join('\n\n');
  const names = personal ? ['Personal'] : roles;
  let timer, monitor;
  async function usage() {
    const browserBytes = await Promise.all(
      pages.map((page) => page.evaluate(async () => (await navigator.storage.estimate()).usage))
    );
    return (await bytes(host.dir)) + browserBytes.reduce((a, b) => a + b, 0);
  }
  const setup = Date.now();
  try {
    const users = names.map((name) => ({
      name,
      username: 'trial' + name.toLowerCase(),
      password: randomUUID(),
    }));
    if (!personal) {
      const db = storage(host.dir);
      try {
        const owner = await db.auth('setup', users[0]);
        for (const user of users.slice(1)) {
          const { code } = db.admin(db.session(owner.key), 'invite', { label: user.name });
          await db.auth('join', { ...user, code });
        }
      } finally {
        db.close();
      }
    }
    for (const user of users) {
      const ctx = await browser.newContext();
      contexts.push(ctx);
      const page = await ctx.newPage();
      pages.push(page);
      page.setDefaultTimeout(15000);
      await page.goto(host.url + (personal ? '/?personal' : ''));
      if (!personal) {
        await page.fill('[name=username]', user.username);
        await page.fill('[name=password]', user.password);
        await page.click('.gate .primary');
      }
      await page.waitForSelector('header');
      await synced(page);
      if (pages.length === 1) {
        await page.evaluate(
          ({ title, desc, body }) => {
            if (db.tasks.length) throw Error('Expected a fresh workspace.');
            if (body)
              (db.resources ??= []).push({
                id: crypto.randomUUID(),
                kind: 'Reference',
                name: 'Planning guide',
                summary: 'Terms for your task',
                body,
                examples: '',
                tests: '',
                references: [],
                sops: [],
              });
            db.tasks.push({
              id: 1,
              title,
              desc,
              owner: -1,
              reviewer: -1,
              minutes: 0,
              type: 0,
              date: '',
              bin: '',
              p: 0,
              s: 0,
              events: [],
              checks: [],
            });
            commit();
          },
          {
            title: c.title,
            desc,
            body: includeGuide ? glossary + '\n\n' + guide.split('## Choice\n')[1].trim() : '',
          }
        );
        await synced(page);
      }
      if (personal) {
        await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
        await ctx.setOffline(true);
      }
      await page.reload();
      await page.waitForSelector('header');
      const state = await page.evaluate(() => {
        openTask(1);
        return [db.tasks.length, db.tasks[0].title, db.tasks[0].desc, db.accounts[me].name];
      });
      assert.deepEqual(state.slice(0, 3), [1, c.title, desc]);
      if (!personal) assert.equal(state[3], user.name);
      if (verify && includeGuide && user.name === 'Contributor') {
        await page.evaluate(() => go('library', 4));
        await page.locator('[data-a^="readReference:"]').first().click();
        const text = await page.locator('body').innerText();
        for (const term of glossary.split('\n\n')) assert(text.includes(term.split('\n')[1]));
      }
    }
    if (verify && guided && process.argv.includes('--operator') && ['T1', 'T5'].includes(c.id)) {
      const launch = c.id === 'T1';
      const role = launch ? 'Owner' : 'Engineering';
      const page = pages[names.indexOf(role)];
      const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
      const startTime = Date.now();
      await click('Prepare a brief');
      const assigned = await page
        .locator('.screen p')
        .filter({ hasText: 'Decision owner' })
        .innerText();
      const values = launch
        ? {
            audience: 'New US customers',
            promise: 'Show the correct cost per workspace across all three pages.',
            exclusions: 'Do not send the offer or share the partner discount.',
            label: 'Correct the annual price and savings',
            proof:
              'Card 5 shows $300 per workspace. Twelve payments of $30 cost $360. The saving is $60.',
            verifier: 'Owner',
            failure: 'The email says $90, help charges per seat and card 4 approval is stale.',
          }
        : {
            audience: 'Reviewers',
            promise: 'Keep a reviewer note across a disconnect and reconnect.',
            exclusions: 'Do not reuse change 17 approval or its expired exception.',
            label: 'Recover the original note on change 18',
            proof: 'Check the exact sentence in Chrome and Mac WebKit after reconnect.',
            verifier: 'Engineering',
            failure:
              'The note changes, the old decision counts or the Mac WebKit result is missing.',
          };
      await page.locator('summary').filter({ hasText: 'Evidence and limits' }).click();
      for (const [key, value] of Object.entries(values))
        await page.fill('.screen [name=' + key + ']', value);
      await click('Save edition');
      await synced(page);
      const saved = await page.evaluate(() => ({ draft: task().briefs?.at(-1), me }));
      assert.equal(saved.draft.values.failure, values.failure);
      assert.equal(saved.draft.values.exclusions, values.exclusions);
      assert.equal(saved.draft.outcomes[0].label, values.label);
      assert.equal(saved.draft.outcomes[0].proof, values.proof);
      await click('Preview work');
      await page.getByText(/Choose a reviewer other than the author/).waitFor();
      await click('Close preview');
      await page.selectOption('[data-change=reviewer]', { label: 'Reviewer' });
      await synced(page);
      await click('Preview work');
      await page.getByText('Decision owner · Reviewer', { exact: true }).waitFor();
      assert.equal(await page.getByText(/Choose a reviewer other than the author/).count(), 0);
      assert.equal(await page.evaluate(() => task().briefs.length), 1);
      console.log('Decision assigned to Reviewer without submitting or approving.');
      console.log('Informed walkthrough only', c.id, role, assigned, Date.now() - startTime, 'ms');
    }
    const size = await bytes(host.dir);
    const used = await usage();
    assert.equal(trialStop({ elapsed: Date.now() - setup, bytes: used }), null);
    console.log(c.id, used, 'estimated workspace bytes including browser storage');
    console.log(c.id, names.join(', '), size, 'server bytes', personal ? 'offline' : 'shared');
    if (verify) return;
    const folder = join(homedir(), 'VERITAS Trial');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, c.id + '-' + randomUUID() + '.jsonl');
    const build = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    let active = 0;
    await pages[active].bringToFront();
    const started = Date.now();
    const log = async (event, details = {}) => {
      const elapsed = Date.now() - started;
      await appendFile(
        file,
        JSON.stringify({ event, elapsedMs: elapsed, account: names[active], ...details }) + '\n',
        { mode: 0o600 }
      );
      console.log((elapsed / 1000).toFixed(1), 'seconds', names[active], event);
    };
    console.log(c.goal);
    console.log('Local notes', file);
    await log('start', {
      mode,
      build,
      case: c.id,
      chrome: browser.version(),
      setupMs: started - setup,
      serverBytes: size,
      at: new Date().toISOString(),
    });
    let reason = 'interrupted',
      stopped = false;
    const stop = (why) => {
      if (stopped) return;
      stopped = true;
      reason = why;
      console.log('Trial stopped. Keep expansion on hold.', reason);
      input.close();
    };
    async function monitorUsage() {
      try {
        const why = trialStop({ elapsed: Date.now() - started, bytes: await usage() });
        if (why) return stop(why);
        if (!stopped) monitor = setTimeout(monitorUsage, 2000);
      } catch {
        stop('measurement unavailable');
      }
    }
    monitor = setTimeout(monitorUsage, 2000);
    timer = setTimeout(
      () => {
        stop('time limit');
      },
      45 * 60 * 1000
    );
    input.once('SIGINT', () => input.close());
    console.log(
      'Type a number here to switch roles. Use mark plus your observation, event for the change, or done to reset. Use fictional text only.'
    );
    names.forEach((name, i) => console.log(i + 1, name));
    console.log('Report a problem immediately with stop approval, stop action or stop loss.');
    for await (const line of input) {
      const cmd = line.trim();
      const why = trialStop({ command: cmd, elapsed: Date.now() - started, bytes: await usage() });
      if (stopped) break;
      if (why) {
        stop(why);
        break;
      }
      if (cmd === 'done') {
        reason = 'closed';
        break;
      }
      if (cmd === 'event') {
        console.log(c.trigger);
        await log(cmd);
        continue;
      }
      if (/^mark( |$)/.test(cmd)) {
        await log('mark', { note: cmd.slice(4).trim() });
        continue;
      }
      if ((cmd === 'offline' || cmd === 'online') && c.id === 'T5') {
        await contexts[3].setOffline(cmd === 'offline');
        await log(cmd, { target: 'Reviewer' });
        continue;
      }
      if (/^[1-5]$/.test(cmd) && names[Number(cmd) - 1]) {
        active = Number(cmd) - 1;
        await pages[active].bringToFront();
        await log('switch');
        continue;
      }
      console.log('Unknown command. No note saved.');
    }
    stopped = true;
    await log(reason, { serverBytes: await bytes(host.dir), hold: reason !== 'closed' });
  } finally {
    clearTimeout(timer);
    clearTimeout(monitor);
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await host.close();
  }
}
try {
  if (verify) for (const c of cases) for (let i = 0; i < (guided ? 1 : 2); i++) await run(c);
  else await run(cases.find((c) => c.id === selection));
} finally {
  input?.close();
  await browser.close();
}
