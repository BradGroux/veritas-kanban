import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, signup, launch, synced } from './support.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { outline } from '../public/report-slides.js';

test('an empty, invalid or restricted outline cannot be exported', () => {
  const data = { open: 1, groups: Array.from({ length: 4 }, () => ({ items: [] })) };
  const summary = { id: 0, title: 'Request', text: 'Approve' };
  assert.throws(() => outline(data, 'Nobody', [summary]));
  for (const rows of [[], [summary, summary], [{ ...summary, text: '' }], [{ ...summary, id: 5 }]])
    assert.throws(() => outline(data, 'Leadership', rows));
});

test('local PowerPoint export in light and dark keeps private work out and author edits across refresh', async (t) => {
  const b = await launch();
  t.after(() => b.close());
  for (const personal of [true, false]) {
    const s = await start();
    t.after(() => s.close());
    const p = await b.newPage({ viewport: { width: personal ? 390 : 1280, height: 850 } });
    p.setDefaultTimeout(4000);
    p.on('pageerror', (e) => console.error(e.message));
    if (personal) {
      await p.goto(s.url + '/?personal');
      await p.waitForFunction(() => navigator.serviceWorker.controller);
      await p.context().setOffline(true);
    } else await signup(p, s.url);
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
      db.tasks = [1, 2, 3].map((id) => ({
        id,
        p: 0,
        title: 'Internal forecast ' + id,
        s: id === 1 ? 2 : 1,
        type: 0,
        owner: 0,
        reviewer: -1,
        minutes: 0,
        bin: '',
        date: '',
        events: [],
        checks: [],
        block: id === 2 ? 'Pending' : '',
        desc: 'Private',
        output: '',
      }));
      commit();
      go('mine');
    }, personal);
    await synced(p);
    await p.locator('[data-a=myReports]').press('Enter');
    const area = p.locator('vk-trends'),
      slides = area.locator('[data-slides]');
    const open = async () => {
      await area.getByText('Prepare a project update', { exact: true }).click();
      await area.getByText('Prepare slides', { exact: true }).click();
      await slides.locator('section').first().waitFor();
    };
    await open();
    const audience = area.getByRole('combobox', { name: 'Audience', exact: true });
    const text = slides.getByLabel('Slide text').filter({ visible: true }).first();
    await text.fill('PRIVATE OWNER INFORMATION');
    await audience.selectOption('External readers');
    assert.equal(await text.inputValue(), '');
    await text.fill('Confirm the schedule');
    await slides.getByRole('button', { name: 'Move up · Progress' }).press('Enter');
    await p.evaluate(() => {
      db.tasks[1].block = '';
      commit();
    });
    await synced(p);
    await area.getByRole('button', { name: 'Refresh', exact: true }).click();
    await open();
    assert.equal(await text.inputValue(), 'Confirm the schedule');
    const changes=slides.getByText(/Figures changed.*Blocked changed from 1 to 0/);
    await changes.waitFor();
    await text.fill('Confirm the revised schedule');
    assert.ok(await changes.isVisible());
    const save = slides.getByRole('button', { name: 'Download PowerPoint' });
    await save.click();
    await slides.getByText('Check the audience and figures first.').waitFor();
    await slides.getByLabel(/I checked/).check();
    if (personal) {
      await p.evaluate(() => {
        const original = downloadBlob;
        downloadBlob = () => {
          downloadBlob = original;
          throw Error('Interrupted');
        };
      });
      await save.click();
      await slides.getByText(/Could not build the file/).waitFor();
      assert.equal(await text.inputValue(), 'Confirm the revised schedule');
      assert.ok(await changes.isVisible());
    } else {
      await p.evaluate(() => {
        window.savedRole=db.accounts[me].role;
        db.accounts[me].role='viewer';
      });
      await save.click();
      await slides.getByText(/Refresh the report before exporting/).waitFor();
      await p.evaluate(() => {
        db.accounts[me].role=window.savedRole;
        session.revision++;
      });
      await text.fill('Check the next release');
      await slides.getByLabel(/I checked/).check();
      await save.click();
      await slides.getByText(/Refresh the report before exporting/).waitFor();
      await p.evaluate(() => {
        session.revision--;
      });
      await text.fill('Confirm the revised schedule');
      await slides.getByLabel(/I checked/).check();
      await p.evaluate(() => {
        const original = api;
        api = async (...args) => {
          const state = await original(...args);
          if (args[0] !== 'state') return state;
          const withdrawn = structuredClone(state);
          withdrawn.accounts[withdrawn.slot].role = 'viewer';
          return withdrawn;
        };
        window.restoreSource = () => { api = original; };
      });
      await save.click();
      await slides.getByText(/Your outline is still here/).waitFor();
      assert.equal(await text.inputValue(),'Confirm the revised schedule');
      await p.evaluate(() => { window.restoreSource(); delete window.restoreSource; });
      await p.evaluate(() => {
        delete window.savedRole;
      });
    }
    const file = p.waitForEvent('download', { timeout: 4500 });
    await save.click();
    const downloaded = await file.catch(async (err) => {
      throw Error(await slides.innerText(), { cause: err });
    });
    await changes.waitFor({state:'detached'});
    const bytes = await readFile(await downloaded.path());
    assert.ok(bytes.length > 10000);
    if (process.env.SLIDE_EVIDENCE)
      await writeFile(
        join(process.env.SLIDE_EVIDENCE, personal ? 'offline.pptx' : 'team.pptx'),
        bytes
      );
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.close();
  }
});
