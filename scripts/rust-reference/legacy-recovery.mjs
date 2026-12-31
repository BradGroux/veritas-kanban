// Exercise the original server and its own verifier before importing either format.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  backupWorkspace,
  verifyWorkspaceBackup,
  restoreWorkspace,
} from '../../standalone/store.js';

const sha = (raw) => createHash('sha256').update(raw).digest('hex');
export async function archives(host, owner, workspace, run) {
  const path = (name) => join(host.dir, name);
  const cli = (...args) => run(path('unused'), ...args);
  const video = Buffer.alloc(320000);
  video.write('ftyp', 4);
  const upload = {
    action: 'save',
    workspace,
    task: 1,
    data: video.toString('base64'),
    type: 'video/mp4',
  };
  const ref = { id: sha(video) };
  await owner('room', {
    workspace,
    action: 'send',
    project: 0,
    task: 1,
    body: 'Rehearsal message',
    request: crypto.randomUUID(),
  });
  for (const version of [1, 2]) {
    if (version === 2) {
      assert.equal((await owner('recordings', upload)).id, ref.id);
      await owner('recordings', { ...upload, task: 2 });
    }
    const file = path('web-' + version + '.json');
    const manifest = backupWorkspace(host.dir, file);
    assert.equal(manifest.version, version);
    assert.equal(verifyWorkspaceBackup(file).sha256, manifest.sha256);
    const raw = await readFile(file, 'utf8');
    const report = cli('verify', file);
    assert.equal(report.format, 'veritas-web-7.' + version);
    assert.equal(report.sha256, manifest.sha256);
    assert.deepEqual(report.counts, manifest.counts);
    assert.equal(report.inventory.boardMessages, 1);
    assert.equal(report.inventory.attachments.files, 1);
    assert.equal(report.recordings.bytes, version === 1 ? 0 : video.length);
    const damaged = path('broken-' + version);
    await writeFile(
      damaged,
      version === 1
        ? raw.replace('Rehearsal', 'Discarded')
        : raw.replace(upload.data, 'x' + upload.data.slice(1)),
      { mode: 0o600 }
    );
    assert.throws(() => cli('restore', damaged, path('bad')));
    await assert.rejects(access(path('bad')));
    if (version === 1) {
      const copy = path('earlier');
      assert.equal(cli('restore', file, copy).workspace, workspace);
      const doc = JSON.parse(raw);
      // Recompute the archive checksum so these failures exercise the records.
      const row = doc.payload.privateState.runs[0];
      const original = row.record;
      for (const change of [
        (r) => {
          r.events = [];
        },
        (r) => {
          r.request.project = 999;
        },
        (r) => {
          r.request.event.ready = 1;
        },
        (r) => {
          r.request.watchGrant = crypto.randomUUID();
        },
        (r) => {
          r.definition.steps = [];
        },
      ]) {
        const record = JSON.parse(original);
        change(record);
        row.record = JSON.stringify(record);
        doc.manifest.sha256 = sha(JSON.stringify(doc.payload));
        await writeFile(damaged, JSON.stringify(doc));
        assert.throws(() => verifyWorkspaceBackup(damaged));
        assert.throws(() => cli('verify', damaged));
        assert.throws(() => cli('restore', damaged, path('bad')));
        await assert.rejects(access(path('bad')));
      }
      row.record = original;
      doc.payload.roomMessages[0].actor = crypto.randomUUID();
      doc.manifest.sha256 = sha(JSON.stringify(doc.payload));
      await writeFile(damaged, JSON.stringify(doc));
      assert.throws(() => cli('verify', damaged));
    } else {
      restoreWorkspace(file, path('reference-rollback'));
      return { file, ref, upload, raw };
    }
  }
}
export async function playback(recovered, ref, upload) {
  const { workspace, data } = upload;
  const read = (action, task, status = 200) =>
    recovered('recordings', { action, workspace, task, id: ref.id }, status);
  assert.deepEqual(await read('seek', 1), { ok: true, type: upload.type });
  assert.equal((await read('play', 1)).data, data);
  await read('unlink', 1);
  await read('unlink', 1);
  await read('play', 1, 404);
  assert.equal((await read('export', 2)).data, data);
  assert.equal((await recovered('recordings', upload)).id, ref.id);
  assert.equal((await recovered('recordings', upload)).id, ref.id);
  await recovered('recordings', { ...upload, guide: {} }, 400);
}
