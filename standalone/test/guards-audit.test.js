import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Helper profiles, gate authority and backup limits ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(4000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    assert.deepEqual(
      await p.evaluate(async () => {
        const { assignmentError, helperChoices } = await import('/assignments.js'),
          { gateError } = await import('/gates.js');
        const row = db.tasks[0],
          profile = { project: row.p, key: 'Veritas', types: [row.type] },
          updated = { ...db, helperProfiles: [profile] };
        const out = [
          assignmentError(db, updated, db.accounts, [], { role: 'admin' }),
          helperChoices(updated, row, db.accounts).find((x) => x.key === 'Veritas').limits,
        ];
        row.gate = { approval: true, proof: 1 };
        out.push(
          gateError(
            db,
            { ...db, goalEvents: [...(db.goalEvents || []), { kind: 'detach', task: row.id }] },
            db.accounts,
            { role: 'member' }
          )
        );
        const { makeBackup } = await import('/personal-backup.js'),
          { openRecordingStore } = await import('/recording-store.js');
        const store = await openRecordingStore('sample', () => true),
          state = { ...(await api('state')), journal: [] };
        const encode = TextEncoder.prototype.encode;
        try {
          TextEncoder.prototype.encode = () => ({ length: 134217729 });
          for (const op of [() => makeBackup(state), () => store.backup([])])
            try {
              await op();
            } catch (e) {
              out.push(e.message);
            }
        } finally {
          TextEncoder.prototype.encode = encode;
        }
        return out;
      }),
      [
        'Only the owner can edit agent profiles.',
        ['Route unavailable'],
        'Only an owner or admin can unlink a required goal.',
        'This board exceeds the 128 MiB backup limit. Keep this profile intact.',
        'Select fewer tasks.',
      ]
    );
  });
