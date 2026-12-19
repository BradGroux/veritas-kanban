import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, executableAccess } from '../storage/fs-helpers.js';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { z } from 'zod';

export const piIsolationFlags = [
  '--no-session',
  '--no-tools',
  '--no-extensions',
  '--no-mcp',
  '--no-skills',
  '--no-themes',
  '--no-prompt-templates',
  '--no-context-files',
  '--offline',
] as const;
const commands = ['get_state', 'get_available_models', 'get_session_stats'];
export const piIdleRequests = commands
  .map((type) => JSON.stringify({ type, id: type }) + '\n')
  .join('');
const response = z.object({
  type: z.literal('response'),
  id: z.string(),
  command: z.string(),
  success: z.literal(true),
  data: z.unknown(),
});
const model = z.object({ provider: z.string().min(1), id: z.string().min(1) });

export function readPiCapabilities(output: string) {
  const entries = output
    .trim()
    .split('\n')
    .map((line) => response.parse(JSON.parse(line)));
  if (entries.length !== commands.length) throw new Error('Unexpected response count');
  const [state, available, stats] = commands.map((command) => {
    const entry = entries.find((e) => e.id === command && e.command === command);
    if (!entry) throw new Error('Unmatched command');
    return entry.data;
  });
  const current = z
    .object({
      sessionId: z.string().min(1),
      isStreaming: z.literal(false),
      isCompacting: z.literal(false),
      model: model.nullish(),
    })
    .parse(state);
  z.object({
    sessionId: z.literal(current.sessionId),
    userMessages: z.literal(0),
    toolCalls: z.literal(0),
  }).parse(stats);
  const { models } = z.object({ models: z.array(model) }).parse(available);
  return models.some(
    (m) => m.provider === current.model?.provider && m.id === current.model.id && m.id !== 'unknown'
  );
}

export function piEnvironment(directory: string) {
  return {
    HOME: directory,
    TMPDIR: directory,
    PI_CODING_AGENT_DIR: join(directory, 'agent'),
    PI_SKIP_VERSION_CHECK: '1',
    PI_OFFLINE: '1',
    PATH: [
      dirname(process.execPath),
      '/usr/bin',
      '/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ].join(':'),
  };
}

function invoke(file: string, args: string[], cwd: string, input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd,
        env: piEnvironment(cwd),
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: 512 * 1024,
        encoding: 'utf8',
        shell: false,
      },
      (err, out) => (err ? reject(err) : resolve(out))
    );
    child.stdin?.on('error', () => {
      /* early exit is checked via status and complete replies */
    });
    child.stdin?.end(input);
  });
}

export interface PiReadiness {
  executable: 'missing' | 'found' | 'unavailable';
  version: 'unchecked' | 'unsupported' | '1.8.0' | '1.10.0';
  protocol: 'unchecked' | 'incompatible' | 'compatible' | 'timeout';
  model: 'unchecked' | 'setup required' | 'available';
  policy: 'dispatch disabled';
}

// Only the server selects executable paths. Never use saved profile commands or arguments.
export async function probePi(
  paths: readonly string[] = ['/opt/homebrew/bin/pi', '/usr/local/bin/pi', '/usr/bin/pi']
): Promise<PiReadiness> {
  const result: PiReadiness = {
    executable: 'missing',
    version: 'unchecked',
    protocol: 'unchecked',
    model: 'unchecked',
    policy: 'dispatch disabled',
  };
  let file: string | undefined;
  for (const path of paths) {
    try {
      await access(path, executableAccess);
      file = path;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.executable = 'unavailable';
    }
  }
  if (!file) return result;
  result.executable = 'found';
  const cwd = await mkdtemp(join(tmpdir(), 'vk-pi-'));
  try {
    const version = (await invoke(file, ['--version'], cwd)).trim();
    if (version !== '1.8.0' && version !== '1.10.0') return { ...result, version: 'unsupported' };
    result.version = version;
    const output = await invoke(
      file,
      ['--mode', 'rpc', ...piIsolationFlags, ...(version === '1.10.0' ? ['--no-approve'] : [])],
      cwd,
      piIdleRequests
    );
    result.model = readPiCapabilities(output) ? 'available' : 'setup required';
    result.protocol = 'compatible';
  } catch (error) {
    if ((error as { killed?: boolean }).killed) result.protocol = 'timeout';
    else if (result.version === 'unchecked') result.executable = 'unavailable';
    else result.protocol = 'incompatible';
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  return result;
}

let active: Promise<PiReadiness> | undefined;
export function checkLocalPi() {
  return (active ??= probePi().finally(() => {
    active = undefined;
  }));
}
