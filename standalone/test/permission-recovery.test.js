import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Recovery boundaries in ' + (dark ? 'dark' : 'light'), async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(6000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
      go('settings');
    }, dark);
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const errors = await p.evaluate(async () => {
      const { readBackup } = await import('/personal-backup.js');
      const { validate, proposed } = await import('/transfer.js');
      const { configure } = await import('/recurrence.js');
      const { updateLink, linkError } = await import('/links.js');
      const { validateArchive } = await import('/archive.js');
      const out = [];
      const actor = { role: 'member', id: 'sam' };
      for (const op of [
        () => readBackup({ size: 134217729 }),
        () => readBackup(new Blob(['{'])),
        () => readBackup(new Blob(['{"manifest":{"format":"veritas-personal-copy"}}'])),
        () => validate({}),
        () => proposed(actor, { role: 'owner', actor: 'sam' }),
        () => proposed({ ...actor, role: 'removed' }, {}),
        () =>
          proposed(actor, { actor: 'sam', role: 'member', operation: 'reset', confirmed: false }),
      ]) {
        try {
          await op();
          out.push('unexpected success');
        } catch (e) {
          out.push(e.message);
        }
      }
      const rule = { id: 'a', project: 0, paused: true };
      out.push(
        configure(
          { projects: ['A'], archived: [0], recurring: [rule] },
          { id: 'a', action: 'resume' },
          0,
          Date.now(),
        ),
        rule.paused,
      );
      out.push(
        linkError({ tasks: [{ id: 1, links: [{ v: 1, kind: 'invalid', target: 2 }] }] }),
        updateLink({ tasks: [] }, 1, { target: 2 }, true),
      );
      const row = { id: 1, p: 0, bin: 'archive' };
      out.push(validateArchive({ tasks: [row] }, { tasks: [{ ...row, p: 1 }] }, Date.now()));
      return out;
    });
    assert.deepEqual(errors, [
      'Choose a personal backup up to 128 MiB.',
      'Invalid personal backup. Use an intact VERITAS 7 personal backup file.',
      'This is a partial copy. Download a personal backup from the original board.',
      'Choose an unmodified Veritas settings file (version 1).',
      'Your access changed. Reopen Settings.',
      'Your access changed. Reopen Settings.',
      'Confirm the settings change first.',
      'Restore this project before resuming.',
      true,
      'Invalid task link.',
      'Task unavailable.',
      'Restore the task before moving it.',
    ]);
    await p.evaluate(() =>
      reviewSettings('Restore mode', [], 'Restore mode', async () => {
        throw Error('Workspace unavailable');
      }),
    );
    await p.click('dialog .primary');
    await p.waitForSelector('dialog [role=alert]:has-text("Workspace unavailable")');
    assert.equal(await p.locator('dialog button:disabled').count(), 0);
    assert.equal(await p.innerText('dialog button:focus'), 'Cancel');
    await p.keyboard.press('Escape');
    await p.setInputFiles('#profile-file', {
      name: 'invalid.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('unreadable'),
    });
    await p.getByText('Couldn’t read this photo. Try another image.').waitFor();
    assert.equal(await p.isEnabled('#profile-file'), true);
    await p.click('[data-a=directory]');
    await p.click('[data-a="directory:general"]');
    const file = p.locator('[data-change=restoreMode]');
    for (const buffer of [Buffer.alloc(2097153), Buffer.from('{"selectedMode":"unknown"}')]) {
      await file.setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer });
      await p
        .getByText('Choose a settings JSON file with a valid product mode (up to 2 MB).')
        .waitFor();
      assert.equal(await p.locator('dialog[open]').count(), 0);
    }
    await file.setInputFiles({
      name: 'settings.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"selectedMode":"solo-coding"}'),
    });
    await p.getByRole('button', { name: 'Restore mode', exact: true }).click();
    await synced(p);
    await p.reload();
    await p.waitForSelector('header');
    assert.equal(await p.evaluate(() => db.productMode.selectedMode), 'solo-coding');
  });
for (const dark of [false, true])
  test('Check role and file recovery, dark=' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
    }, dark);
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const checks = await p.evaluate(async () => {
      const { parseIssues } = await import('/imports.js');
      const { validReference } = await import('/goals.js');
      const { positionAfter } = await import('/feed.js');
      const { assignmentError } = await import('/assignments.js');
      const { planMigration } = await import('/migrate.js');
      const { prepareRecord, readRecords, saveRecord } = await import('/migration-receipts.js');
      const row = {
        workspace_id: 'workspace',
        storage_state: 'active',
        id: 'task_a',
        task_json: '{',
      };
      const results = [];
      const old = { tasks: [] },
        accounts = [
          { role: 'viewer', id: 'one' },
          { role: 'removed', id: 'two' },
        ];
      const task = { owner: -1, reviewer: -1, id: 1 };
      const assignment = (detail) =>
        assignmentError(old, { tasks: [{ ...task, ...detail }] }, accounts);
      results.push(
        assignment({ owner: 0 }),
        assignment({ reviewer: 0 }),
        assignment({ watchers: ['two'] }),
        assignmentError(old, { tasks: [], helperProfiles: [{}] }, accounts, [], accounts[0]),
      );
      results.push(validReference('https://['), validReference('https://example.org'));
      for (const f of [
        () => parseIssues('github', '{'),
        () => planMigration(db, '{'),
        () => planMigration(db, JSON.stringify([row])),
        () => positionAfter('rev-123', 'rev-', 122),
        () => prepareRecord({ backupId: 'short' }),
      ]) {
        try {
          await f();
          results.push('accepted');
        } catch (e) {
          results.push(e.message);
        }
      }
      const factory = IDBFactory.prototype.open;
      try {
        IDBFactory.prototype.open = function (...args) {
          if (args[0] !== 'veritas-upgrade-receipts') return factory.apply(this, args);
          const req = { error: Error('Storage unavailable') };
          queueMicrotask(() => req.onerror());
          return req;
        };
        await readRecords('offline', 'owner');
      } catch (e) {
        results.push(e.message);
      } finally {
        IDBFactory.prototype.open = factory;
      }
      const put = IDBObjectStore.prototype.put;
      try {
        IDBObjectStore.prototype.put = function (...args) {
          const result = put.apply(this, args);
          if (this.name === 'operations') this.transaction.abort();
          return result;
        };
        await saveRecord({ destination: 'offline', owner: 'owner', mutation: 'one' });
      } catch (e) {
        results.push(e.message);
      } finally {
        IDBObjectStore.prototype.put = put;
      }
      results.push(await readRecords('offline', 'owner'));
      return results;
    });
    assert.deepEqual(checks, [
      'Choose an eligible workspace owner.',
      'Choose an eligible workspace reviewer.',
      'Choose an active workspace member to watch this task.',
      'Only an owner or admin can edit helper profiles.',
      false,
      true,
      'Check the GitHub JSON syntax.',
      'Choose tasks.json from the 6.4 export.',
      'Invalid task JSON for task_a',
      'Change cursor no longer available.',
      'Check the original backup before continuing.',
      'Storage unavailable',
      'Could not save the private migration record.',
      [],
    ]);
  });
