import { execFile } from 'node:child_process';
import { realpath } from '../storage/fs-helpers.js';
import { promisify } from 'node:util';
import type { CommitEvidence } from '@veritas-kanban/shared';
import { ValidationError } from '../middleware/error-handler.js';

const execute = promisify(execFile);

export function githubOrigin(origin: string) {
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    origin
  )?.[1];
  return repo && !repo.includes('/.') ? repo : undefined;
}

export async function resolveEvidence(
  directory: string,
  prefix: string
): Promise<Pick<CommitEvidence, 'id' | 'committedAt' | 'githubRepo'>> {
  if (!/^[a-f0-9]{4,64}$/i.test(prefix))
    throw new ValidationError('Enter 4 to 64 hexadecimal characters.');
  try {
    const cwd = await realpath(directory.replace(/^~\//, (process.env.HOME ?? '~') + '/'));
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
    );
    async function git(...args: string[]) {
      const { stdout } = await execute('git', ['--no-replace-objects', ...args], {
        cwd,
        timeout: 5000,
        maxBuffer: 65536,
        env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' },
      });
      return stdout.trim();
    }
    if ((await realpath(await git('rev-parse', '--show-toplevel'))) !== cwd) throw new Error();
    const id = await git('rev-parse', '--disambiguate=' + prefix.toLowerCase());
    if (
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id) ||
      (await git('cat-file', '-t', id)) !== 'commit'
    )
      throw new Error();
    const committedAt = await git('show', '-s', '--no-show-signature', '--format=%cI', id);
    if (!Number.isFinite(Date.parse(committedAt))) throw new Error();
    const githubRepo = githubOrigin(
      await git('config', '--local', '--get', 'remote.origin.url').catch(() => '')
    );
    return { id, committedAt, ...(githubRepo ? { githubRepo } : {}) };
  } catch {
    throw new ValidationError(
      'Cannot verify this commit. Check the configured repository and use a longer or full commit ID.'
    );
  }
}
