import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, verifyFixture } from './fixture.mjs';
import { antigravityChat, codexChat, execute, providerSettings } from './run.mjs';
import { dispatch, profiles, openClawOptions, providerCommand } from './providers.mjs';

function sample(t) {
  const job = { ...fixture(), profile: 'codex-cli' };
  t.after(() => rm(job.repository, { recursive: true, force: true }));
  const controller = new AbortController();
  const run = (provider) => execute(job, () => {}, controller.signal, provider);
  return { job, run, controller };
}
const edit = ({ cwd }) => writeFile(join(cwd, 'price.cjs'), 'module.exports = (p,q) => p*q;\n');
test('disposable rehearsal replays only the assigned patch against the original tests', async () => {
  const signal = new AbortController().signal;
  const profile = 'codex-cli';
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null' };
  let root;
  const check = (run) =>
    verifyFixture(
      profile,
      async (repository, revision) => {
        root = repository;
        return run(repository, revision);
      },
      env,
      signal
    );
  const valid = await check((repository, expectedRevision) =>
    execute(
      { profile, repository, expectedRevision, title: 'Multiply', description: '', test: 'node' },
      () => {},
      signal,
      edit
    )
  );
  assert.equal(valid.exit, 0);
  await assert.rejects(readFile(join(root, 'price.cjs')), { code: 'ENOENT' });
  for (const change of [
    { revision: 'stale' },
    { profile: 'other' },
    { exit: 1 },
    { diff: valid.diff.replace('p*q', 'p+q') },
    {
      diff:
        valid.diff +
        'diff --git a/extra b/extra\nnew file mode 100644\n--- /dev/null\n+++ b/extra\n@@ -0,0 +1 @@\n+extra\n',
    },
  ]) {
    await assert.rejects(
      check((_, revision) => ({ ...valid, revision, ...change })),
      /The test/
    );
    await assert.rejects(readFile(join(root, 'price.cjs')), { code: 'ENOENT' });
  }
});
test('patch and passing tests leave the original unchanged', async (t) => {
  const { job, run } = sample(t);
  const result = await run(edit);
  assert.equal(result.exit, 0);
  assert.match(result.diff, /p\*q/);
  assert.match(result.log, /multiple units/);
  assert.match(await readFile(join(job.repository, 'price.cjs'), 'utf8'), /price \+ quantity/);
});
test('provider subprocesses and checks use the action Node runtime', async (t) => {
  for (const testCommand of ['node', 'npm']) {
    const { job, run } = sample(t);
    job.test = testCommand;
    const result = await run(async ({ cwd, run: command }) => {
      const check = 'require("node:assert/strict").equal(process.execPath, ' +
        JSON.stringify(process.execPath) + ');';
      await command('node', ['-e', check]);
      await writeFile(join(cwd, 'price.cjs'), check + 'module.exports = (p,q) => p*q;');
      if (testCommand === 'npm')
        await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    });
    assert.equal(result.exit, 0, result.log);
    assert.match(result.log, /multiple units/);
  }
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
  await assert.rejects(dispatch({ profile: 'unknown-client' }), /Unknown provider/);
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
  const source = { ...openai, ...anthropic };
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

test('the Mac action checks only the selected provider destination', () => {
  for (const [profile, provider, field, expected] of [
    ['buzz-agent', 'openai', 'OPENAI_COMPAT_BASE_URL', 'https://api.openai.com/v1'],
    ['buzz-agent', ' OpenAI-Compat ', 'OPENAI_COMPAT_BASE_URL', 'https://api.openai.com/v1'],
    ['buzz-agent', 'anthropic', 'ANTHROPIC_BASE_URL', 'https://api.anthropic.com'],
  ]) {
    const source = {
      BUZZ_AGENT_PROVIDER: provider,
      OPENAI_COMPAT_BASE_URL: 'https://other.invalid',
      ANTHROPIC_BASE_URL: 'https://other.invalid',
      OPENAI_COMPAT_API_KEY: 'sample-key',
      ANTHROPIC_API_KEY: 'sample-key',
    };
    for (const address of [expected, expected + '/']) {
      assert.deepEqual(
        providerSettings(profile, { ...source, [field]: address }),
        providerSettings(profile, { ...source, [field]: undefined })
      );
    }
    assert.throws(() => providerSettings(profile, source), (error) => {
      assert.match(error.message, /^Provider /);
      assert.ok(error.message.includes(field));
      assert.doesNotMatch(error.message, /other.invalid|sample-key/);
      return true;
    });
    assert.deepEqual(providerSettings('codex-cli', source), {});
  }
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

// Use the real stdio dispatcher and isolated checkout, replacing only the provider process.
function acpFixture(mode, seen) {
  return (ctx) =>
    dispatch({
      ...ctx,
      progress: (message) => seen.push(message),
      launch: (command, args) => {
        if (ctx.profile === 'antigravity') {
          assert.equal(command, 'agy');
          assert.deepEqual(args, ['acp', '--process-per-session', '--sandbox', '--disable-telemetry']);
        }
        return ctx.launch(process.execPath, [
          '-e',
          `
      const send = msg => console.log(JSON.stringify({jsonrpc: "2.0", ...msg}));
      const sessionId = process.argv[1];
      let checkout, turn;
      function complete(id) {
        require('node:fs').writeFileSync('price.cjs','module.exports = (p,q) => p*q;');
        send({id,result:{stopReason:'end_turn'}});
      }
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {id, method, params, result} = JSON.parse(line);
        if (method === 'initialize') return send({id, result:{protocolVersion:1}});
        if (method === 'session/new') {
          checkout = params.mcpServers[0]?.name;
          return send({id, result:{sessionId}});
        }
        if (sessionId === 'antigravity-permissions' && !method) {
          if (id === 'own' && result?.outcome?.outcome === 'selected') {
            return send({id:'foreign', method:'session/request_permission', params:{sessionId,
              options:[{kind:'allow_once',optionId:'once'}], toolCall:{kind:'execute',
                rawInput:{ServerName:'different-server', ToolName:'write_file'}}}});
          }
          if (id === 'foreign' && result?.outcome?.outcome === 'cancelled') return complete(turn);
          process.exit(5);
        }
        if (method !== 'session/prompt' || !sessionId.trim() || params.sessionId !== sessionId)
          process.exit(3);
        if (sessionId === 'antigravity-permissions') {
          if (!checkout?.startsWith('veritas_checkout_')) process.exit(4);
          turn = id;
          return send({id:'own', method:'session/request_permission', params:{sessionId,
            options:[{kind:'allow_once',optionId:'once'}], toolCall:{kind:'execute',
              rawInput:{ServerName:checkout, ToolName:'write_file'}}}});
        }
        if (sessionId === 'disconnect') process.exit(17);
        if (sessionId === 'depleted')
          return send({id, error:{code:-32603, message:'HTTP status 402 Payment Required: usage balance exhausted. Private details.'}});
        for (const source of ['unrelated', sessionId])
          send({method:'session/update', params:{sessionId:source, update:{sessionUpdate:'tool_call'}}});
        send({id:id-1,result:{stopReason:'cancelled'}});
        complete(id);
      });
    `,
          mode,
        ]);
      },
    });
}

test('ACP rejects an empty session before dispatching a prompt', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'acp-stdio';
  await assert.rejects(run(acpFixture(' ', [])), /invalid session/i);
});

test('A disconnect after prompt dispatch is a run failure', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'acp-stdio';
  await assert.rejects(run(acpFixture('disconnect', [])), /Provider disconnected during the run/);
});

test('Antigravity uses the official sandboxed ACP CLI and returns a checked patch', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'antigravity';
  const seen = [];
  const result = await run(acpFixture('antigravity-permissions', seen));
  assert.equal(result.exit, 0);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /permission denied/i);
});

test('Each ACP profile ignores foreign progress and late acknowledgements', async (t) => {
  for (const profile of ['copilot', 'grok-build', 'buzz-agent', 'buzz-goose', 'acp-stdio']) {
    const { job, run } = sample(t);
    job.profile = profile;
    const seen = [];
    const result = await run(acpFixture(profile, seen));
    assert.equal(result.exit, 0, profile);
    assert.equal(seen.length, 1, profile);
  }
});

test('Codex waits for its own turn even when completion and start arrive together', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'codex-app-server';
  const seen = [];
  const result = await run((ctx) =>
    dispatch({
      ...ctx,
      progress: (message) => seen.push(message),
      launch: () =>
        ctx.launch(process.execPath, [
          '-e',
          `
        const send = msg => console.log(JSON.stringify(msg));
        const threadId = 'task-thread';
        require('node:readline').createInterface({input:process.stdin}).on('line', line => {
          const {id, method, params} = JSON.parse(line);
          if (method === 'initialize') return send({id,result:{}});
          if (method === 'initialized') return;
          if (method === 'thread/start') return send({id,result:{thread:{id:threadId}}});
          if (method !== 'turn/start' || params.threadId !== threadId) process.exit(3);
          require('node:fs').writeFileSync('price.cjs','module.exports = (p,q) => p*q;');
          for (const turnId of ['old', 'current']) {
            send({method:'item/started',params:{threadId,turnId}});
            const turn = {id:turnId,status:turnId==='old'?'failed':'completed'};
            send({method:'turn/completed',params:{threadId,turn}});
          }
          send({id,result:{turn:{id:'current'}}});
        });
      `,
        ]),
    })
  );
  assert.equal(result.exit, 0);
  assert.equal(seen.length, 1);
});

test('Claude Code uses login and sends only stdin to a noninteractive editor', async () => {
  const profile = 'claude-code';
  const prompt = 'Fix totals in the billing module.';
  const [command, args, input] = await dispatch({ profile, prompt, run: (...args) => args });
  assert.equal(command, 'claude');
  assert.equal(providerCommand(profile), command);
  assert.equal(input, prompt);
  assert.ok(!args.includes(prompt));
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Edit,Write,Glob,Grep');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(providerSettings(profile, { ANTHROPIC_API_KEY: 'unused' }), {});
});

test('Pi coding uses its ChatGPT connection and file tools only', async () => {
  const profile = 'pi-cli';
  const [cmd, args, prompt] = await dispatch({profile, prompt: 'Fix totals', run: (...args) => args});
  assert.equal(cmd, providerCommand(profile));
  assert.equal(cmd, 'pi');
  assert.match(args[args.indexOf('--model') + 1], /^openai-codex\//);
  assert.equal(args[args.indexOf('--tools') + 1], 'read,edit,write,grep,find,ls');
  assert.ok(args.includes('--no-extensions') && args.includes('--no-mcp'));
  assert.equal(prompt, 'Fix totals');
});

test('Codex chat rejects API billing and missing login before sending', async () => {
  for (const stderr of ['Logged in using an API key', 'Not logged in']) {
    let calls = 0;
    await assert.rejects(codexChat('draft', undefined, async (_, args) => {
      calls++;
      assert.deepEqual(args, ['login', 'status']);
      return {stderr, stdout: ''};
    }), /Sign in/);
    assert.equal(calls, 1);
  }
});

test('Codex chat requires a completed turn and passes no API key or prompt in argv', async () => {
  for (const complete of [true, false]) {
    const call = (cmd, args, options) => {
      assert.equal(cmd, 'codex');
      if (args[0] === 'login') return {stderr: 'Logged in using ChatGPT', stdout: ''};
      assert.equal(options.env.OPENAI_API_KEY, undefined);
      assert.ok(args.includes('read-only') && args.includes('shell_tool'));
      assert.ok(!args.includes('draft'));
      const stdout = JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'hello'}}) +
        (complete ? '\n{"type":"turn.completed"}' : '');
      return Object.assign(Promise.resolve({stdout}), {child:{stdin:{
        on() {}, end(text) { assert.equal(text, 'draft'); }
      }}});
    };
    const reply = codexChat('draft', undefined, call);
    if (complete) assert.equal(await reply, 'hello');
    else await assert.rejects(reply, /complete reply/);
  }
});

test('Antigravity chat sends a single text turn on stdin using the CLI account', async () => {
  const call = (name, args, options) => {
    assert.equal(name, 'agy');
    assert.ok(args.includes('--no-server') && args.includes('--disable-slash-commands'));
    assert.ok(!args.includes('Fictional question'));
    assert.equal(options.env.GEMINI_API_KEY, undefined);
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    assert.ok(settings.permissions.deny.includes('command(*)'));
    const stdout = JSON.stringify({ event: 'result',
      result: { status: 'SUCCESS', response: 'Fictional answer' } });
    return Object.assign(Promise.resolve({ stdout }), { child: { stdin: {
      on() {},
      end(line) {
        const { event, message } = JSON.parse(line);
        assert.equal(event, 'user');
        assert.match(message.content, /Fictional question$/);
      },
    } } });
  };
  assert.equal(await antigravityChat('Fictional question', undefined, call), 'Fictional answer');
});

test('Grok reports exhausted usage without exposing the raw response', async (t) => {
  const { job, run } = sample(t);
  job.profile = 'grok-build';
  await assert.rejects(run(acpFixture('depleted', [])), {
    message: 'Provider usage balance exhausted. Check your Grok plan before retrying.',
  });
});
test('cancel stops an agent the client started in another process group', { skip: process.platform === 'win32' }, async (t) => {
  const { run, controller } = sample(t);
  let agent;
  const started = Date.now();
  await assert.rejects(run(async ({ run, cwd }) => {
    const client = `const child = require('node:child_process').spawn(process.execPath,
      ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });
      require('node:fs').writeFileSync('agent.pid', String(child.pid)); setTimeout(() => {}, 20000);`;
    const working = run(process.execPath, ['-e', client]);
    working.catch(() => {});
    const file = join(cwd, 'agent.pid');
    while (!agent) agent = Number(await readFile(file, 'utf8').catch(() => '')) || undefined;
    controller.abort();
    await working;
  }));
  assert.ok(Date.now() - started < 10000);
  assert.throws(() => process.kill(agent, 0), { code: 'ESRCH' });
});
