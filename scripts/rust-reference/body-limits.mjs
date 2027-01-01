import { fileURLToPath } from 'node:url';
// Exercise the three independent budgets using valid JSON padded with spaces.
// No large files or private request bodies are retained by the test driver.
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { credentials, start } from '../../standalone/test/support.js';

const binary = process.argv[2];
assert.ok(isAbsolute(binary));
process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
const mib = 1024 * 1024;
async function exercise(native) {
  if (native) process.env.VERITAS_TEST_NATIVE = binary;
  else delete process.env.VERITAS_TEST_NATIVE;
  const host = await start({ PATH: '', VERITAS_SAVE_MIB: '9' });
  const rows = [];
  try {
    const request = async (path, input, headers = {}, size, chunked = false) => {
      const text = JSON.stringify(input);
      const source = Buffer.from(
        text + ' '.repeat(size === undefined ? 0 : size - Buffer.byteLength(text))
      );
      async function* parts() {
        for (let i = 0; i < source.length; i += 32768) yield source.subarray(i, i + 32768);
      }
      const response = await fetch(host.url + '/api/' + path, {
        method: 'POST',
        headers: { origin: host.url, 'content-type': 'application/json', ...headers },
        body: chunked ? parts() : source,
        duplex: 'half',
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json();
      return { status: response.status, body, headers: response.headers };
    };
    const setup = await request('setup', credentials);
    assert.equal(setup.status, 200);
    const auth = {
      cookie: setup.headers.get('set-cookie').split(';')[0],
      'x-veritas-user': setup.body.actor,
    };
    const get = async () => await (await fetch(host.url + '/api/state', { headers: auth })).json();
    const state = await get();
    const { workspace, version, revision } = state;
    const save = {
      workspace,
      version,
      revision,
      name: credentials.name,
      mutation: randomUUID(),
      data: {
        ...state.prefs,
        projects: ['Fixture'],
        types: ['Work'],
        tasks: [],
        messages: [],
        templates: [],
      },
    };
    const check = async (path, data, headers, n, expected, chunked = false) => {
      const { status, body } = await request(path, data, headers, n, chunked);
      const label = [native ? 'native' : 'reference', path, n, chunked];
      assert.equal(status, expected, JSON.stringify([...label, status, body.error]));
      if (expected === 413)
        assert.equal(body.error, 'Workspace exceeds ' + (n - 1) / mib + ' MiB.');
      rows.push([path, n, chunked, status, body.error ?? null]);
      return body;
    };
    await check('save', save, {}, 8 * mib + 1, 413);
    await check('workspace', save, {}, 8 * mib + 1, 413, true);
    await check(
      'connections/owner',
      { workspace, version: 1, command: 'list' },
      auth,
      8 * mib,
      200
    );
    await check(
      'connections/owner',
      { workspace, version: 1, command: 'list' },
      auth,
      8 * mib + 1,
      413,
      true
    );
    // Owner controls use the ordinary JSON budget. An array at the limit
    // reaches object validation without dispatching a provider operation.
    for (const path of ['defaultAgent', 'squad', 'agent/capacity', 'agent/attempts', 'agent/handoff']) {
      await check(path, [], auth, 8 * mib, 400);
      await check(path, [], auth, 8 * mib + 1, 413, true);
    }
    await check('save', save, auth, 9 * mib + 1, 413);
    await check('workspace', save, auth, 9 * mib + 1, 413, true);
    assert.equal((await get()).revision, revision);
    const receipt = await check('save', save, auth, 9 * mib, 200, true);
    assert.deepEqual(await check('save', save, auth, 9 * mib, 200), receipt);
    const read = await check(
      'workspace',
      { workspace, action: 'read', resource: 'projects' },
      auth,
      9 * mib,
      200
    );
    assert.deepEqual(read.data.projects, ['Fixture']);
    const owner = (command, data) =>
      request('connections/owner', { workspace, version: 1, command, ...data }, auth);
    const { code, grantId } = (
      await owner('create', {
        policy: {
          caller: 'Fixture',
          project: '0',
          edition: '1',
          action: 'project.summary',
          fields: ['revision'],
          approval: false,
          maxMillis: 15000,
          maxRequests: 2,
          maxConcurrent: 1,
          maxCents: 0,
          expires: Date.now() + 90000,
        },
      })
    ).body;
    assert.ok(code && grantId);
    assert.equal((await owner('resume', { grantId })).status, 200);
    const caller = { 'x-veritas-caller': code };
    for (const [path, body] of [
      ['connections/caller/v1/discover', { workspace }],
      ['connections/caller', { workspace, version: 1, command: 'discover' }],
    ]) {
      await check(path, body, caller, 131072, 200);
      await check(path, body, caller, 131073, 413, true);
    }
    await request('logout', {}, auth);
    await check('save', save, auth, 8 * mib + 1, 413);
    return rows;
  } finally {
    await host.close();
  }
}
const reference = await exercise(false);
const native = await exercise(true);
assert.deepEqual(native, reference);
console.log(JSON.stringify({ matched: native.length, checks: native }));
