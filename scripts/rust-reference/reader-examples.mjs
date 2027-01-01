import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openReader } from '../../standalone/connection-reader.js';
import { credentials, start } from '../../standalone/test/support.js';

const docUrl = new URL('../../docs/v7/CONNECTION-READER.md', import.meta.url);
const doc = await readFile(docUrl, 'utf8');
const sample = doc.match(/^```js\n([\s\S]*?)^```$/m)?.[1];
assert(sample, 'The reader guide must include its JavaScript example.');
const boundary = sample.indexOf('\n\n');
assert(boundary > 0, 'The example must separate imports from its statements.');

const sourceDir = new URL('../../standalone/', import.meta.url);
const originalDirectory = process.cwd();
const clientDirectory = await mkdtemp(join(tmpdir(), 'vk-reader-example-'));
let server;
try {
  const fixtureModule = join(clientDirectory, 'example.mjs');
  await copyFile(new URL('example-connection.js', sourceDir),
    join(clientDirectory, 'example-connection.js'));
  // Keep the guide's relative import and literal statements. Bind only the
  // reader and workspace variables that the guide expects from the caller.
  await writeFile(fixtureModule, `${sample.slice(0, boundary)}
export default async function (reader, workspace, console) {
${sample.slice(boundary + 2)}
}
`);
  const { default: importDocumentedPage } = await import(pathToFileURL(fixtureModule));
  process.chdir(fileURLToPath(sourceDir));
  server = await start();
  process.chdir(clientDirectory);

  let actor = '';
  let cookie = '';
  async function owner(path, data) {
    const response = await fetch(server.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        'content-type': 'application/json',
        origin: server.url,
        ...(cookie ? { cookie, 'x-veritas-user': actor } : {}),
      },
      body: data && JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200, `Expected owner request to succeed: ${path}`);
    const nextCookie = response.headers.get('set-cookie');
    if (nextCookie) cookie = nextCookie.split(';', 1)[0];
    return response.json();
  }
  ({ actor } = await owner('setup', credentials));
  const initial = await owner('state');
  const { workspace } = await owner('changes');
  assert(workspace && actor && cookie);

  const task = {
    id: 1, p: 0, title: 'Reader example task', desc: '',
    owner: -1, reviewer: -1, s: 0, type: 0, minutes: 0, date: '',
    bin: '', checks: [], events: [],
  };
  const board = {
    ...initial.prefs,
    projects: ['Reader example'], types: ['Task'], messages: [], templates: [],
    tasks: [task],
  };
  async function save(previous) {
    return owner('save', {
      revision: previous.revision,
      version: previous.version,
      name: credentials.name,
      mutation: randomUUID(),
      data: board,
    });
  }
  const saved = await save(initial);

  const grant = await owner('connections/reader', { workspace, version: 1, scope: 'changes.read' });
  assert(grant.id && grant.code);
  assert.equal(grant.actor, actor);
  const reader = openReader(server.url, workspace, grant.actor, (url, init) =>
    fetch(url, {
      ...init,
      headers: { ...init.headers, 'x-veritas-reader': grant.code },
    })
  );
  async function executeSample() {
    const logged = [];
    await importDocumentedPage(reader, workspace, { log: (...args) => logged.push(...args) });
    assert.equal(logged.length, 1);
    return logged[0];
  }
  function inspect(change) {
    const database = new DatabaseSync('local-reader.sqlite');
    try {
      if (change) database.exec(change);
      return {
        checkpoints: database.prepare('SELECT seq FROM checkpoints').all().map(r => r.seq),
        records: database.prepare('SELECT task,seq,revision FROM records').all().map(r => ({ ...r })),
      };
    } finally {
      database.close();
    }
  }

  const first = await executeSample();
  assert.deepEqual(first, { count: 1, more: false });
  const before = inspect();
  assert.deepEqual(before, {
    checkpoints: [1], records: [{ task: 1, seq: 1, revision: saved.revision }],
  });
  task.title = 'Reader example edited task';
  const updated = await save(saved);
  inspect("CREATE TRIGGER abort_checkpoint BEFORE INSERT ON checkpoints BEGIN SELECT RAISE(ABORT,'Reader example interruption'); END");
  await assert.rejects(executeSample(), /Reader example interruption/);
  assert.deepEqual(inspect('DROP TRIGGER abort_checkpoint'), before);

  const resumed = await executeSample();
  assert.deepEqual(resumed, { count: 1, more: false });
  const after = inspect();
  assert.deepEqual(after, {
    checkpoints: [2], records: [{ task: 1, seq: 2, revision: updated.revision }],
  });
  const exhausted = await executeSample();
  assert.deepEqual(exhausted, { count: 0, more: false });
  assert.deepEqual(inspect(), after);
  await owner('connections/reader', { workspace, version: 1, disconnect: grant.id });
  await assert.rejects(executeSample(), { status: 401 });
  assert.deepEqual(inspect(), after);

  console.log(JSON.stringify({
    engine: process.env.VERITAS_TEST_NATIVE ? 'native' : 'node',
    docSha256: createHash('sha256').update(doc).digest('hex'),
    sampleSha256: createHash('sha256').update(sample).digest('hex'),
    results: {
      first, resumed, exhausted, flushFenced: true,
      persistedCheckpoints: [1, 2], projectionRetainsOneTask: true, revokedStatus: 401,
    },
  }));
} finally {
  process.chdir(originalDirectory);
  try {
    await server?.close();
  } finally {
    await rm(clientDirectory, { recursive: true, force: true });
  }
}
