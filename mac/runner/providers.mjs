import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { writeFile, realpath, lstat } from 'node:fs/promises';

// Follow the Node selected by the action shebang, even with a version manager.
// A GUI launch must not pick up the rest of the installer’s interactive PATH.
export function actionPath(node, home) {
  const nodeBin = dirname(node);
  if (nodeBin.includes(':'))
    throw Error('Choose a Node installation outside paths containing a colon.');
  return (
    nodeBin +
    ':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:' +
    join(home, '.local/bin') +
    ':' +
    join(home, '.grok/bin') +
    ':' +
    join(home, '.npm-global/bin')
  );
}

const acp = {
  copilot: [
    'copilot',
    '--acp',
    '--stdio',
    '--no-auto-update',
    '--disable-builtin-mcps',
    '--no-custom-instructions',
    '--no-ask-user',
    '--no-experimental',
  ],
  'grok-build': ['grok', 'agent', '--no-leader', 'stdio'],
  antigravity: ['agy', 'acp', '--process-per-session', '--sandbox', '--disable-telemetry'],
  'buzz-agent': ['buzz-agent'],
  'buzz-goose': [
    '/Applications/Buzz.app/Contents/Resources/bin/goose-acp',
    '--with-builtin',
    'developer',
  ],
  'acp-stdio': ['veritas-acp'],
};
export function providerCommand(profile) {
  if (Object.hasOwn(acp,profile)) return acp[profile][0];
  if (profile === 'pi-cli') return 'pi';
  if (profile === 'claude-code') return 'claude';
  if (profile === 'hermes-cli') return 'hermes';
  if (profile === 'openclaw') return 'openclaw';
  if (profiles.includes(profile)) return 'codex';
  throw Error('Invalid assignment.');
}

export const profiles = [
  ...Object.keys(acp),
  'codex-cli',
  'codex-sdk',
  'codex-app-server',
  'claude-code',
  'pi-cli',
  'hermes-cli',
  'openclaw',
];

// The native approval covers a single edit inside this checkout, never a command.
async function editOption(params, cwd, session) {
  const tool = params.toolCall;
  if (!session || params.sessionId !== session || tool?.kind !== 'edit') return;
  const raw = tool.rawInput;
  const name = raw?.fileName ?? raw?.file_path;
  if (typeof name !== 'string' || !name || name.split('/').includes('..')) return;
  const file = isAbsolute(name) ? name : join(cwd, name);
  if (
    typeof file !== 'string' ||
    !isAbsolute(file) ||
    file.split('/').some((part) => ['..', '.git'].includes(part.toLowerCase()))
  )
    return;
  if (raw.fileName && raw.file_path && raw.fileName !== raw.file_path) return;
  if (
    !tool.locations?.length &&
    !(raw.file_path && typeof raw.old_string === 'string' && typeof raw.new_string === 'string')
  )
    return;
  if (tool.locations?.some((l) => l.path !== file && l.path !== name)) return;
  const root = await realpath(cwd);
  const path = relative(root, join(await realpath(dirname(file)), file.split('/').at(-1)));
  if (!path || path.startsWith('..') || path.split('/').includes('.git')) return;
  try {
    if (!(await lstat(file)).isFile()) return;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return params.options.find((o) => o.kind === 'allow_once')?.optionId;
}

// Stdio only. A permission prompt cannot grant additional rights silently.
async function protocol(child, cwd, prompt, profile, progress) {
  const codex = profile === 'codex-app-server';
  const checkoutServer = profile === 'antigravity'
    ? 'veritas_checkout_' + randomUUID().replaceAll('-', '') : 'checkout';
  let seq = 0,
    workSent = false,
    session,
    turnStart,
    done,
    fail;
  const pending = new Map();
  const completed = new Promise((yes, no) => {
    done = yes;
    fail = no;
  });
  completed.catch(() => {});
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const call = (method, params) =>
    new Promise((yes, no) => {
      const id = ++seq;
      pending.set(id, { yes, no });
      send({ id, method, params });
      if (method === 'turn/start' || method === 'session/prompt') workSent = true;
    });
  function stop(cause) {
    const err = Error(
      workSent
        ? 'Provider disconnected during the run. Check the agent before retrying.'
        : cause?.code === 'ENOENT'
          ? 'Could not start ' + child.spawnfile + '. Check installation.'
          : profile === 'buzz-agent' && cause === 2 && !session
            ? 'Provider setup failed. Check BUZZ_AGENT_PROVIDER, the model and the API key in the Buzz Agent launch environment.'
            : 'Provider closed the connection. Check installation and sign-in.'
    );
    for (const p of pending.values()) p.no(err);
    pending.clear();
    fail(err);
  }
  child.on('error', stop);
  child.on('close', stop);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const { id, method, params } = msg;
    if (!method) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (profile === 'grok-build' && msg.error && /\b402\b/.test(msg.error.message) &&
          /usage balance (?:is )?exhausted/i.test(msg.error.message)) {
        p.no(Error('Provider usage balance exhausted. Check your Grok plan before retrying.'));
        return;
      }
      if (msg.error)
        p.no(
          Error(
            msg.error.code === -32000
              ? 'Provider requires authentication.'
              : 'Provider rejected a request. Check version and sign-in.'
          )
        );
      else p.yes(msg.result);
    } else if (id != null) {
      if (method === 'session/request_permission') {
        const tool = params.toolCall;
        // This name belongs to the checkout process passed only to this session below.
        const ownCheckout = profile === 'antigravity' && session && params.sessionId === session &&
          tool?.kind === 'execute' && tool.rawInput?.ServerName === checkoutServer &&
          ['list_files', 'read_file', 'write_file'].includes(tool.rawInput.ToolName);
        const optionId = ownCheckout
          ? params.options.find(option => option.kind === 'allow_once')?.optionId
          : await editOption(params, cwd, session).catch(() => null);
        if (!optionId)
          progress('Additional permission denied. Only isolated checkout tools are authorized.');
        send({
          id,
          result: {
            outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' },
          },
        });
      } else send({ id, error: { code: -32601, message: 'Unsupported client capability' } });
    } else if (codex) {
      if (
        !turnStart ||
        params?.threadId !== session ||
        !['turn/completed', 'item/started'].includes(method)
      )
        return;
      // Notifications can arrive before the start reply on the same stream.
      const turnId = await turnStart.catch(() => null);
      if (!turnId) return;
      if (method === 'turn/completed' && params.turn?.id === turnId) {
        if (params.turn.status === 'completed') done();
        else fail(Error('Codex did not complete the turn.'));
      } else if (method === 'item/started' && params.turnId === turnId) {
        progress('Agent is working in the isolated checkout.');
      }
    } else if (
      session &&
      method === 'session/update' &&
      params?.sessionId === session &&
      params.update?.sessionUpdate === 'tool_call'
    ) {
      progress('Agent is working in the isolated checkout.');
    }
  });
  try {
    const clientInfo = { name: 'veritas', version: '7.0.0' };
    if (codex) {
      await call('initialize', { clientInfo, capabilities: {} });
      send({ method: 'initialized' });
      const result = await call('thread/start', {
        cwd,
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: 'workspace-write',
      });
      session = result?.thread?.id;
      if (typeof session !== 'string' || !session.trim())
        throw Error('Provider returned an invalid thread. No prompt was sent.');
      turnStart = call('turn/start', {
        threadId: session,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
      }).then((reply) => reply?.turn?.id);
      const turnId = await turnStart;
      if (typeof turnId !== 'string' || !turnId.trim())
        throw Error('Provider returned an invalid turn.');
      await completed;
    } else {
      const init = await call('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo,
      });
      if (init.protocolVersion !== 1) throw Error('Unsupported ACP version.');
      // Supply the same repository-scoped file tools to clients that need them.
      const mcpServers =
        ['buzz-agent', 'antigravity'].includes(profile)
          ? [
              {
                name: checkoutServer,
                command: process.execPath,
                args: [join(import.meta.dirname, 'checkout-tools.mjs'), cwd],
                env: [],
              },
            ]
          : [];
      const result = await call('session/new', { cwd, mcpServers });
      if (typeof result?.sessionId !== 'string' || !result.sessionId.trim())
        throw Error('ACP returned an invalid session. No prompt was sent.');
      session = result.sessionId;
      const turn = await call('session/prompt', {
        sessionId: session,
        prompt: [{ type: 'text', text: prompt }],
      });
      if (turn.stopReason !== 'end_turn') throw Error('ACP did not finish the task.');
    }
  } finally {
    lines.close();
  }
}

export async function dispatch({ profile, cwd, prompt, launch, run, progress, signal, env, base }) {
  if (!profiles.includes(profile)) throw Error('Unknown provider.');
  if (profile === 'claude-code')
    return run('claude', [
      '-p', '--no-session-persistence', '--setting-sources', '',
      '--settings', '{"disableAllHooks":true}', '--strict-mcp-config',
      '--disable-slash-commands', '--no-chrome', '--max-turns', '25',
      '--permission-mode', 'dontAsk', '--tools', 'Read,Edit,Write,Glob,Grep',
      '--allowedTools', 'Read(./**),Edit(./**),Glob,Grep',
    ], prompt);
  if (profile === 'pi-cli')
    return run('pi', [
      '--print', '--no-session', '--model', 'openai-codex/gpt-5.6-luna',
      '--no-extensions', '--no-mcp', '--no-context-files', '--no-skills',
      '--no-prompt-templates', '--tools', 'read,edit,write,grep,find,ls',
    ], prompt);
  if (profile === 'codex-cli')
    return run(
      'codex',
      [
        'exec',
        '--ephemeral',
        '--ignore-user-config',
        '--sandbox',
        'workspace-write',
        '--json',
        '-',
      ],
      prompt
    );
  if (profile === 'codex-sdk') {
    // The installer imports this module in a clean source tree. Only the
    // installed action has the SDK, and only this route needs it.
    const { Codex } = await import('@openai/codex-sdk');
    const sdk = new Codex({ codexPathOverride: 'codex', env, config: { mcp_servers: {} } });
    const thread = sdk.startThread({
      workingDirectory: cwd,
      sandboxMode: 'workspace-write',
      approvalPolicy: 'never',
      networkAccessEnabled: false,
    });
    const stream = await thread.runStreamed(prompt, { signal });
    let completed = false;
    for await (const event of stream.events) {
      if (event.type === 'turn.failed') throw Error('SDK turn failed.');
      if (event.type === 'turn.completed') completed = true;
      if (event.type === 'item.started') progress('Codex SDK started work.');
    }
    if (!completed) throw Error('SDK returned no completed turn.');
    return;
  }
  if (profile === 'hermes-cli') return run('hermes', ['-z', prompt]);
  if (profile === 'openclaw') {
    // Only the user-installed action can opt into a separate Codex-backed profile.
    const state = process.env.VERITAS_OPENCLAW_CODEX_STATE;
    const primary = process.env.VERITAS_OPENCLAW_CODEX_MODEL;
    const options = openClawOptions(cwd, state, primary);
    const config = join(base, 'openclaw.json');
    await writeFile(config, JSON.stringify(options), { mode: 0o600 });
    return run(
      'openclaw',
      ['agent', '--local', '--session-id', randomUUID(), '--message', prompt, '--json'],
      null,
      { OPENCLAW_CONFIG_PATH: config, ...(state ? { OPENCLAW_STATE_DIR: state } : {}) }
    );
  }
  const codex = profile === 'codex-app-server';
  const [cmd, ...args] = codex
    ? ['codex', 'app-server', '--stdio', '--strict-config']
    : acp[profile];
  const extra = profile === 'buzz-goose' ? { GOOSE_PROVIDER: 'codex', GOOSE_MODEL: 'gpt-5.5' } : {};
  await protocol(launch(cmd, args, extra), cwd, prompt, profile, progress);
}

export function openClawOptions(cwd, state, primary) {
  const defaults = { workspace: cwd, skipBootstrap: true };
  const options = {
    agents: { defaults },
    tools: { fs: { workspaceOnly: true }, allow: ['read', 'write', 'edit'] },
  };
  if (state === undefined && primary === undefined) return options;
  if (!state || !isAbsolute(state) || !/^openai\/[a-zA-Z0-9_.-]+$/.test(primary || ''))
    throw Error('Provider requires both a dedicated OpenClaw state directory and an OpenAI model.');
  defaults.model = { primary };
  defaults.models = { [primary]: { agentRuntime: { id: 'codex' } } };
  options.plugins = {
    entries: { codex: { enabled: true, config: { appServer: { homeScope: 'user' } } } },
  };
  return options;
}
