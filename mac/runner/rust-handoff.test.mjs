// Run the pinned Codex SDK against a disposable executable. Install it first with
// `npm ci --ignore-scripts --omit=optional` in this folder. Set VERITAS_OTHER_RUNNER
// to another installed runner folder to compare a second SDK version.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const binary = resolve(process.env.VERITAS_RUST_BIN ?? fileURLToPath(new URL('../../target/debug/vk', import.meta.url)));
const runners = [
  fileURLToPath(new URL('./', import.meta.url)),
  ...(process.env.VERITAS_OTHER_RUNNER ? [resolve(process.env.VERITAS_OTHER_RUNNER)] : []),
];
const original = 'module.exports = (price, quantity) => price + quantity;\n';
const draft = 'module.exports = (price, quantity) => price * quantity;\n';
const assignmentTitle = 'Fixture assignment';
const sdkFixture = `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
let args = process.argv.slice(2);
assert.equal(args[0], 'exec');
assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
assert.ok(args.includes('approval_policy="never"'));
assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write');
assert.ok(!process.env.CODEX_API_KEY && !process.env.OPENAI_API_KEY);
const cwd = args[args.indexOf('--cd') + 1];
assert.ok(cwd && cwd !== process.env.SOURCE);
assert.ok(fs.readFileSync(0, 'utf8').includes(${JSON.stringify(assignmentTitle)}));
console.log(JSON.stringify({type:'item.started', item:{id:'fixture', type:'agent_message', text:''}}));
const contents = process.env.FIXTURE_CASE === 'fail'
  ? 'module.exports = () => 0;\\n' : ${JSON.stringify(draft)};
fs.writeFileSync(cwd + '/price.cjs', contents);
if (process.env.FIXTURE_CASE === 'outside') fs.writeFileSync(cwd + '/outside.txt', 'Outside the reviewed scope.\\n');
console.log(JSON.stringify({type:'turn.completed', usage:{input_tokens:1, cached_input_tokens:0, output_tokens:1}}));
`;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

for (const runner of runners) {
  const { version } = JSON.parse(await readFile(join(runner, 'node_modules/@openai/codex-sdk/package.json'), 'utf8'));
  const { execute } = await import(pathToFileURL(join(runner, 'run.mjs')));
  const { dispatch } = await import(pathToFileURL(join(runner, 'providers.mjs')));

  test(`SDK ${version} supplies a review-bound patch and test report to the native operator`, async (t) => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-rust-sdk-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const scratch = join(root, 'scratch');
    const trusted = join(root, 'fixture-bin');
    await mkdir(trusted, { mode: 0o700 });
    await writeFile(join(trusted, 'codex'), sdkFixture, { mode: 0o700 });
    const env = {
      PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    };

    for (const scenario of ['pass', 'fail', 'outside', 'moved']) {
      await t.test(scenario, async () => {
        const repository = join(root, scenario);
        await mkdir(repository);
        const git = (...args) => execFileSync('/usr/bin/git', args, { env, cwd: repository, encoding: 'utf8', timeout: 10_000 }).trim();
        const commit = (...args) => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
          '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Fixture', ...args);
        git('init', '-q');
        await writeFile(join(repository, 'price.cjs'), original);
        await writeFile(join(repository, 'price.test.cjs'),
          "const test = require('node:test');const assert = require('node:assert/strict');test('multiple units', () => assert.equal(require('./price.cjs')(125, 3), 375));\n");
        git('add', '--', 'price.cjs', 'price.test.cjs');
        commit();
        const revision = git('rev-parse', 'HEAD');
        const attempt = randomUUID();
        const request = {
          repository, attempt, workspace: randomUUID(), actor: randomUUID(), task: 1,
          expectedRevision: revision, profile: 'codex-sdk', verification: 'diff-check',
          title: assignmentTitle, description: 'Change price.cjs only.', allowedPaths: ['price.cjs'],
        };

        const call = (args, input, error) => {
          const reply = spawnSync(binary, ['worker', 'coding', ...args], {
            env, input: typeof input === 'string' ? input : input === undefined ? undefined : JSON.stringify(input),
            encoding: 'utf8', timeout: 20_000,
          });
          assert.ifError(reply.error);
          if (error) {
            assert.notEqual(reply.status, 0, args.join(' '));
            assert.match(reply.stderr, error);
            assert.equal(reply.stdout, '');
            return;
          }
          assert.equal(reply.status, 0, reply.stderr);
          return JSON.parse(reply.stdout);
        };
        const review = call(['preflight'], request);
        assert.equal(review.attempt, attempt);
        assert.equal(review.revision, revision);
        assert.equal(review.actionCommand, 'node --test');
        assert.equal(review.command, 'git diff --check');
        assert.equal(call(['authorize', scratch], { assignment: request, review }).authorized, true);

        const events = [];
        const result = await execute({
          profile: request.profile, attempt, repository, test: 'node',
          title: request.title, description: request.description, expectedRevision: revision,
        }, (event) => events.push(event), AbortSignal.timeout(15_000), (operation) =>
          dispatch({ ...operation, env: {
            PATH: trusted, HOME: root, FIXTURE_CASE: scenario, SOURCE: repository,
          } }));
        assert.equal(result.attempt, attempt);
        assert.equal(result.revision, revision);
        assert.equal(result.command, review.actionCommand);
        assert.equal(events.filter((event) => event === 'Codex SDK started work.').length, 1);
        assert.equal(result.exit, scenario === 'fail' ? 1 : 0);
        assert.match(result.log, /multiple units/);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), original);

        // Correlation and the physical review apply even when the patch itself is valid.
        const run = (value, error) => call(['run-mac', scratch, attempt], { result: value }, error);
        const rejected = /verified result is missing or changed/i;
        run({ ...result, attempt: randomUUID() }, rejected);
        run({ ...result, revision: 'a'.repeat(40) }, rejected);
        run({ ...result, command: 'npm test' }, rejected);
        // Packages don't know the fixture profile or the manual `run` command. Test
        // builds know both and still refuse them here.
        run({ ...result, profile: 'fixture' }, /verified result is missing or changed|one valid coding record/i);
        call(['run', scratch, attempt], result.diff, /check the assignment|Usage: vk worker coding/i);
        if (scenario === 'outside') {
          run(result, /unapproved or unsupported file/i);
          assert.equal(git('status', '--porcelain'), '');
          return;
        }

        const evidence = run(result);
        assert.deepEqual(evidence.macCheck, {
          command: result.command, exit: result.exit, log: result.log, patchDigest: digest(result.diff),
        });
        assert.equal(evidence.revision, revision);
        assert.equal(evidence.profile, request.profile);
        assert.equal(evidence.log, 'git diff --check passed. It looks for whitespace errors and conflict markers. It ran no tests.');
        assert.equal(evidence.outcome, scenario === 'fail' ? 'failed' : 'verified');
        assert.deepEqual(call(['inspect', scratch, attempt]), evidence);

        const reviewer = randomUUID();
        const apply = (error) => call(['apply', scratch, attempt, evidence.digest], undefined, error);
        apply(/approve the exact verified result/i);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), original);
        if (scenario === 'fail') {
          call(['approve', scratch, attempt, evidence.digest, reviewer], undefined, rejected);
          assert.ok(evidence.diff.includes('module.exports = () => 0'));
          assert.equal(git('status', '--porcelain'), '');
          return;
        }

        call(['approve', scratch, attempt, 'a'.repeat(64), reviewer], undefined, rejected);
        const approval = call(['approve', scratch, attempt, evidence.digest, reviewer]);
        assert.equal(approval.evidenceDigest, evidence.digest);
        assert.equal(approval.revision, revision);
        assert.equal(approval.destination, review.destination);
        assert.equal(git('status', '--porcelain'), '');

        if (scenario === 'moved') {
          commit('--allow-empty');
          apply(/checkout or revision changed/i);
          assert.equal(git('status', '--porcelain'), '');
          assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), original);
        } else {
          assert.equal(apply().state, 'applied');
          assert.equal(git('diff', '--cached', '--name-only'), 'price.cjs');
          assert.equal(git('rev-parse', 'HEAD'), revision);
          assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), draft);
        }
      });
    }
  });
}
