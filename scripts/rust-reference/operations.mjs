// Generate a language-neutral directory from the published client contract.
// The directory lists public names. It does not authorize calls or enable providers.
import { operations } from '../../standalone/operations.js';
import { resources } from '../../standalone/workspace-api.js';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { start, credentials } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';

const path = new URL('../../crates/veritas-api/src/task/operations.json', import.meta.url);
const document = { operations, resources };
const contents = JSON.stringify(document, null, 2) + '\n';
if (process.argv[2] === '--write') {
  writeFileSync(path, contents);
} else {
  assert.ok(process.argv[2]);
  assert.equal(readFileSync(path, 'utf8'), contents);
  process.chdir(fileURLToPath(new URL('../../standalone', import.meta.url)));
  let referenceWorker;
  for (const native of [false, true]) {
    if (native) process.env.VERITAS_TEST_NATIVE = process.argv[2];
    else delete process.env.VERITAS_TEST_NATIVE;
    const host = await start();
    try {
      const user = client(host);
      await user('operations', null, 401);
      await user('setup', credentials);
      assert.deepEqual(await user('operations'), document);
      const state = await user('state');
      const mutation = crypto.randomUUID();
      const request = { workspace: state.workspace, mutation };
      assert.deepEqual(await user('migration-receipt', request), { receipt: null });
      const saved = await user('save', {
        ...state,
        mutation,
        name: credentials.name,
        data: {
          ...state.prefs,
          projects: ['Test'],
          types: ['Task'],
          templates: [],
          messages: [],
          tasks: [],
        },
      });
      await host.restart();
      assert.deepEqual(await user('migration-receipt', request), {
        receipt: { revision: saved.revision },
      });
      const response = await fetch(host.url + '/personal-worker.js');
      assert.equal(response.status, 200);
      // Each server fingerprints its own files. The shell and the code must match.
      const served = await response.text();
      assert.match(served, /^const revision="[a-f0-9]{64}", /);
      // A build with the offline rules also lists their two files.
      const worker = served.replace(/^const revision="[a-f0-9]+"/, 'const revision=""')
        .replace(native ? ',"/personal-core.js","/personal-core.wasm"]' : /$^/, ']');
      if (!native) referenceWorker = worker;
      else assert.ok(worker === referenceWorker, 'The offline shell or worker differs');
    } finally {
      await host.close();
    }
  }
  console.log(
    Object.keys(operations.GET).length,
    Object.keys(operations.POST).length,
    Object.keys(resources).length
  );
}
