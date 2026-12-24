import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './fixture.mjs';
import { execute, providerSettings } from './run.mjs';
import { dispatch, profiles, openClawOptions } from './providers.mjs';

function sample(t) {
  const job = { ...fixture(), profile: 'codex-cli' };
  t.after(() => rm(job.repository, { recursive: true, force: true }));
  const controller = new AbortController();
  const run = (provider) => execute(job, () => {}, controller.signal, provider);
  return { job, run, controller };
}
const edit = ({ cwd }) => writeFile(join(cwd, 'price.cjs'), 'module.exports = (p,q) => p*q;\n');
test('patch and passing tests leave the original unchanged', async (t) => {
  const { job, run } = sample(t);
  const result = await run(edit);
  assert.equal(result.exit, 0);
  assert.match(result.diff, /p\*q/);
  assert.match(result.log, /multiple units/);
  assert.match(await readFile(join(job.repository, 'price.cjs'), 'utf8'), /price \+ quantity/);
});
test('failing checks return evidence with nonzero exit', async (t) => {
  const { run } = sample(t);
  const result = await run(({ cwd }) =>
    writeFile(join(cwd, 'price.cjs'), 'module.exports = () => 0;')
  );
  assert.notEqual(result.exit, 0);
  assert.match(result.log, /multiple units/);
});
test('no patch and unsupported commands fail closed', async (t) => {
  const { job, run } = sample(t);
  await assert.rejects(
    run(async () => {}),
    /no file changes/
  );
  job.test = 'constructor';
  await assert.rejects(run(edit), /Invalid assignment/);
  job.test = 'node';
  job.profile = 'other';
  await assert.rejects(run(edit), /Invalid assignment/);
});
test('reject a dirty repository and changes made during a run', async (t) => {
  const { job, run } = sample(t);
  await assert.rejects(
    run(async (ctx) => {
      await edit(ctx);
      await writeFile(join(job.repository, 'extra'), 'user work');
    }),
    /original checkout changed/
  );
  await assert.rejects(run(edit), /unsaved changes/);
});
test('abort does not deliver a partial patch', async (t) => {
  const { controller, run } = sample(t);
  await assert.rejects(
    run(async (ctx) => {
      await edit(ctx);
      controller.abort();
    }),
    { name: 'AbortError' }
  );
});
test('every profile is documented and available in native and web selectors', async () => {
  for (const file of [
    '../../docs/v7/PROVIDERS.md',
    '../Sources/VeritasMac/CodingTask.swift',
    '../../standalone/public/attempts.js',
  ]) {
    const body = await readFile(new URL(file, import.meta.url), 'utf8');
    for (const profile of profiles) assert.ok(body.includes(profile), file + ' lacks ' + profile);
  }
});
test('OpenClaw native Codex account requires explicit state and model', () => {
  const plain = openClawOptions('/work');
  assert.equal(plain.plugins, undefined);
  assert.equal(plain.agents.defaults.workspace, '/work');
  assert.throws(() => openClawOptions('/work', '/state'));
  assert.throws(() => openClawOptions('/work', undefined, 'openai/model'));
  assert.throws(() => openClawOptions('/work', 'relative', 'openai/model'));
  assert.throws(() => openClawOptions('/work', '/state', 'not-openai/model'));
  const opt = openClawOptions('/work', '/state', 'openai/model');
  assert.equal(opt.plugins.entries.codex.config.appServer.homeScope, 'user');
  assert.equal(opt.agents.defaults.models['openai/model'].agentRuntime.id, 'codex');
  assert.equal(opt.tools.fs.workspaceOnly, true);
});

test('Grok receives file-only instructions and VERITAS runs verification', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'grok-build';
  const result = await run(async ({ prompt, cwd }) => {
    assert.match(prompt, /SearchReplace/);
    assert.match(prompt, /Never request Bash/);
    assert.ok(prompt.includes(job.title) && prompt.includes(job.description));
    await edit({ cwd });
  });
  assert.equal(result.command, 'node --test');
  assert.equal(result.exit, 0);
});

test('Buzz receives the selected model and only its provider key', () => {
  const openai = { OPENAI_COMPAT_MODEL: 'example', OPENAI_COMPAT_API_KEY: 'one' };
  const anthropic = { ANTHROPIC_MODEL: 'other', ANTHROPIC_API_KEY: 'two' };
  const source = { ...openai, ...anthropic, OPENAI_COMPAT_BASE_URL: 'https://example.invalid' };
  for (const [provider, settings] of [
    ['openai', openai],
    ['openai-compat', openai],
    ['anthropic', anthropic],
    ['unknown', {}],
  ]) {
    const selected = { BUZZ_AGENT_PROVIDER: provider, BUZZ_AGENT_MODEL: 'override' };
    assert.deepEqual(providerSettings('buzz-agent', { ...source, ...selected }), {
      ...selected,
      ...settings,
    });
  }
  assert.deepEqual(providerSettings('buzz-agent', source), {});
  assert.deepEqual(providerSettings('codex-cli', source), {});
});

test('Buzz setup errors explain the required configuration without echoing stderr', async () => {
  const { spawn } = await import('node:child_process');
  for (const [profile, exit, expected] of [
    ['buzz-agent', 2, /BUZZ_AGENT_PROVIDER.*model.*API key/],
    ['buzz-agent', 1, /Provider closed the connection/],
    ['acp-stdio', 2, /Provider closed the connection/],
  ]) {
    await assert.rejects(
      dispatch({
        profile,
        launch() {
          const child = spawn(process.execPath, [
            '-e',
            "console.error('private diagnostic'); process.exit(" + exit + ')',
          ]);
          child.stderr.resume();
          child.stdin.on('error', () => {});
          return child;
        },
      }),
      (error) => expected.test(error.message) && !error.message.includes('private diagnostic')
    );
  }
});
