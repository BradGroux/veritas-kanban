// From standalone/, run node test/upgrade-rehearsal.mjs in a checkout containing build 11.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { start, signup, synced, launch, credentials } from './support.js';
import * as current from '../store.js';
const version = 'b451d3025031ecdeec40b4167a4617c3797cf61a';
const native = process.env.VERITAS_TEST_NATIVE;
const root = process.cwd(),
  temp = await mkdtemp(join(tmpdir(), 'vk-upgrade-'));
const browser = await launch();
function inspect(dir) {
  const sql = new DatabaseSync(join(dir, 'veritas.sqlite'), { readOnly: true });
  try {
    return {
      board: JSON.parse(sql.prepare('SELECT data FROM board').get().data),
      roles: sql.prepare('SELECT id,role FROM users ORDER BY slot').all(),
      journal: sql.prepare('SELECT * FROM journal ORDER BY seq').all(),
    };
  } finally {
    sql.close();
  }
}
try {
  const archive = execFileSync('git', ['-C', '..', 'archive', version + ':standalone'], {
    maxBuffer: 128 * 1024 * 1024,
  });
  execFileSync('tar', ['-xf', '-', '-C', temp], { input: archive });
  assert.deepEqual(
    await readFile('package-lock.json'),
    await readFile(join(temp, 'package-lock.json'))
  );
  await symlink(join(root, 'node_modules'), join(temp, 'node_modules'));
  const old = await import(pathToFileURL(join(temp, 'store.js')));
  let before;
  try {
    process.chdir(temp);
    delete process.env.VERITAS_TEST_NATIVE;
    before = await start();
  } finally {
    process.chdir(root);
    if (native) process.env.VERITAS_TEST_NATIVE = native;
  }
  let after;
  try {
    after = await start();
  } catch (error) {
    await before.close();
    throw error;
  }
  try {
    for (const personal of [true, false]) {
      const since = Date.now();
      const p = await browser.newPage();
      p.setDefaultTimeout(10000);
      if (personal) {
        await p.goto(before.url + '/?personal');
        await p.waitForSelector('header');
        await synced(p);
      } else {
        await signup(p, before.url);
        const code = await p.evaluate(async () => (await api('invite', { label: 'Reader' })).code);
        const reader = await browser.newPage();
        await reader.goto(before.url);
        await reader.click('[data-mode=join]');
        for (const [key, val] of Object.entries({
          ...credentials,
          name: 'Reader',
          username: 'reader',
          confirm: credentials.password,
          code,
        }))
          await reader.fill('[name=' + key + ']', val);
        await reader.click('.gate .primary');
        await reader.click('text=I saved my key');
        await reader.waitForSelector('header');
        const id = await reader.evaluate(() => db.accounts[me].id);
        await p.evaluate((id) => api('role', { id, role: 'viewer' }), id);
        await reader.waitForFunction(() => session.accounts[me].role === 'viewer');
        await reader.close();
        await p.reload();
        await p.waitForSelector('header');
        await synced(p);
      }
      for (const title of ['Publish launch pricing', 'Ship the checkout update']) {
        await p.keyboard.press('n');
        await p.fill('.screen [name=title]', title);
        await p.click('.screen .primary');
        await synced(p);
        await p.evaluate(() => go('project', 0));
      }
      await p.evaluate(() => {
        db.tasks[0].output = 'Plan comparison';
        db.tasks[1].sources = [{ name: 'tests.txt', bytes: 'cGFzcw==' }];
        save();
      });
      await synced(p);
      await p.evaluate(() => go('library', 4));
      await p.click('[data-a=editReference]');
      for (const [key, val] of Object.entries({
        title: 'Product launch',
        summary: 'Launch dates',
        body: 'Pricing and checkout go live together.',
      }))
        await p.fill('.screen [name=' + key + ']', val);
      await p.check('[name=sops][value="0"]');
      await p.click('.screen .primary');
      await synced(p);
      const saved = await p.evaluate(async () => (await api('state')).shared);
      assert.equal(saved.tasks.length, 2);
      assert.equal(saved.resources.length, 1);
      if (personal) {
        const backup = await p.evaluate(() => browserBoard.backup(session));
        for (const url of [after.url, before.url]) {
          const fresh = await browser.newPage();
          await fresh.goto(url + '/?personal');
          await fresh.waitForSelector('header');
          await synced(fresh);
          if (url === after.url) await fresh.waitForFunction(() => !!navigator.serviceWorker.controller);
          await fresh.context().setOffline(true);
          const restored = await fresh.evaluate(
            async (raw) => (await browserBoard.preview(new Blob([raw]), session)).restore(),
            JSON.stringify(backup)
          );
          for (const key of ['shared', 'journal', 'accounts', 'prefs'])
            assert.deepEqual(restored[key], backup.state[key]);
          if (url === after.url) {
            await fresh.reload();
            await fresh.waitForSelector('header');
            const reopened = await fresh.evaluate(async () => (await browserBoard.backup(session)).state);
            for (const key of ['shared', 'journal', 'accounts', 'prefs'])
              assert.deepEqual(reopened[key], restored[key], key);
          }
          await fresh.close();
        }
      } else {
        const file = join(temp, 'original.json');
        old.backupWorkspace(before.dir, file);
        const original = inspect(before.dir);
        assert.deepEqual(
          original.roles.map((x) => x.role),
          ['owner', 'viewer']
        );
        for (const [name, lib] of [
          ['upgrade', current],
          ['rollback', old],
        ]) {
          const dest = join(temp, name);
          lib.restoreWorkspace(file, dest);
          const store = lib.storage(dest);
          store.close();
          assert.deepEqual(inspect(dest), original);
          if (lib === current) {
            current.storage(dest).close();
            assert.deepEqual(inspect(dest), original);
          }
        }
        if (native) {
          const { recoverBuild11 } = await import('../../scripts/rust-reference/build11-native.mjs');
          const proof = await recoverBuild11({
            binary: native, directory: temp, archive: file, original, credentials,
          });
          console.log('Native build 11 shared recovery', JSON.stringify(proof));
        }
      }
      console.log(
        personal ? 'Personal' : 'Shared',
        'upgrade and rollback passed',
        Date.now() - since,
        'ms'
      );
      await p.close();
    }
  } finally {
    await before.close();
    await after.close();
  }
} finally {
  process.chdir(root);
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
