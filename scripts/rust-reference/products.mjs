import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { capacity, planMigration, reconciliation } from '../../standalone/public/migrate.js';
import { startFixture } from './client-browser.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');

// Use a fixed export. Retain actual dependency numbers and exceptions. Exclude
// binary contents, browser profile identifiers and machine-specific quota values.
// When Playwright evaluates this function on the candidate page, load the
// migration code served by that executable. Node supplies its own module.
export async function migration(helpers) {
  const { capacity, planMigration, reconciliation } = helpers ?? await import('/migrate.js');
  const board = { projects: ['Personal'], types: ['Work'], order: [0], tasks: [] };
  function task(id, details = {}) {
    const row = { id: 'task_' + id, title: 'Pack ' + id, project: 'Shop', priority: 'high',
      type: 'bug', status: 'todo' };
    return { ...row, workspace_id: 'local', storage_state: 'active', deleted_at: null,
      task_json: JSON.stringify({ ...row, description: 'Check contents', ...details }) };
  }
  const input = [task(1, { blockedBy: ['task_2'], assignee: 'legacy' }), task(2)];
  const source = JSON.stringify(input);
  const events = [];
  const reject = (action, fn) => {
    try { fn(); } catch (error) {
      events.push({ action, status: error.message });
      return;
    }
    throw Error(action + ' unexpectedly succeeded');
  };
  reject('partial export', () => planMigration(board, source.slice(0, -1)));
  reject('missing dependency', () => planMigration(board, JSON.stringify(input.slice(0, 1))));
  reject('duplicate ID', () => planMigration(board, JSON.stringify([...input, task(2)])));
  const plan = planMigration(board, source);
  const { bytes } = capacity(plan, 'Personal', 0);
  events.push({ status: 'preview', original: board.tasks.length, proposed: plan.tasks.length,
    atLimit: capacity(plan, 'Personal', bytes).fits, overLimit: capacity(plan, 'Personal', bytes - 1).fits });
  const report = reconciliation({ ...plan, selected: new Set(),
    tasksById: new Map(plan.tasks.map(t => [t.legacyId, t])) }, 'preview', null);
  events.push({ status: report.phase, rows: report.rows });
  reject('retry imported IDs', () => planMigration(plan.data, source));
  return { source: 'issue:2168', surface: 'migration', scenario: 'legacy-preview-reconciliation', events };
}

export async function products(page) {
  return page.evaluate(async () => {
    const { generate } = await import('/guide-draft.js');
    const { openRecordingStore } = await import('/recording-store.js');
    const fact = { location: 'Runbook', hash: 'a'.repeat(64), owner: 'Lee',
      facts: [{ label: 'Check · Verify delivery', anchor: 'L2' }] };
    const guide = [fact, { ...fact, conflict: true }, { ...fact, retired: true }, fact].map(row =>
      ({ status: row.conflict ? 'conflict' : row.retired ? 'retired' : 'draft',
        sections: generate([row], 'Recovery guide') }));
    const events = [];
    const reject = async (action, fn) => {
      try { await fn(); } catch (error) {
        events.push({ action, status: error.message });
        return;
      }
      throw Error(action + ' unexpectedly succeeded');
    };
    let allowed = true;
    const clips = await openRecordingStore('reference', () => allowed);
    const video = new Blob(['fixture'], { type: 'video/mp4' });
    await reject('empty clip', () => clips.save(1, new Blob([], { type: video.type })));
    await reject('cancel before commit', () => clips.save(1, video, AbortSignal.abort()));
    const ref = await clips.save(1, video);
    const saved = await clips.backup([1]);
    await clips.access(ref, 'unlink');
    await reject('read removed clip', () => clips.access(ref));
    await reject('interrupted restore', () => clips.restore(saved, AbortSignal.abort()));
    await clips.restore(saved);
    const restored = await clips.access(ref);
    events.push({ status: 'restored', bytes: restored.size, identical: (await restored.text()) === 'fixture' });
    allowed = false;
    await reject('read after revocation', () => clips.access(ref));
    return [{ source: 'issue:2451', surface: 'guide', scenario: 'recovery-guide-source-lifecycle', events: guide },
      { source: 'issue:2455', surface: 'recording', scenario: 'local-clip-cancel-and-recover', events }];
  });
}

export async function capture() {
  const workspace = await mkdtemp(join(tmpdir(), 'veritas-product-'));
  let host, browser;
  try {
    const preview = await migration({ capacity, planMigration, reconciliation });
    host = await startFixture(workspace);
    browser = await chromium.launch({ channel: 'chrome' });
    const page = await browser.newPage();
    await page.goto(host.origin + '/?personal');
    await page.locator('header').first().waitFor();
    return [preview, ...(await products(page))];
  } finally {
    try { await browser?.close(); } finally {
      try { await host?.stop(); } finally { await rm(workspace, { recursive: true, force: true }); }
    }
  }
}
