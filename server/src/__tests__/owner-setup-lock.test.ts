import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const execute = promisify(execFile);

it('recovers an interrupted first run and commits one owner across processes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'veritas-owner-lock-'));
  const work = path.join(root, 'workspace');
  const runtime = path.join(work, '.veritas-kanban');
  const record = path.join(runtime, 'security.json');
  try {
    await mkdir(work);
    await writeFile(path.join(work, 'pnpm-workspace.yaml'), 'packages: []');
    const module = new URL('../config/security.ts', import.meta.url).href;
    const worker = async (action: string) =>
      execute(
        process.execPath,
        [
          '--import',
          import.meta.resolve('tsx'),
          '--input-type=module',
          '--eval',
          `import { getSecurityConfig, initializeOwnerSecurity } from ${JSON.stringify(module)};
       getSecurityConfig();
       const won = initializeOwnerSecurity(current => {
         if (process.argv[1] === 'interrupt') process.exit(47);
         return { ...current, passwordHash: process.argv[1] };
       });
       console.log(JSON.stringify({won, owner: getSecurityConfig().passwordHash}));`,
          action,
        ],
        {
          cwd: work,
          env: { ...process.env, DATA_DIR: work, VERITAS_DATA_DIR: '', NODE_ENV: 'production' },
        }
      );
    await expect(worker('interrupt')).rejects.toMatchObject({ code: 47 });
    const results = await Promise.all([worker('first'), worker('second')]);
    const saved = JSON.parse(await readFile(record, 'utf8'));
    expect(results.filter((result) => result.stdout.includes('"won":true'))).toHaveLength(1);
    for (const result of results)
      expect(result.stdout).toContain(`"owner":"${saved.passwordHash}"`);
    await writeFile(record, 'invalid json');
    await expect(worker('retry')).rejects.toThrow();
    expect(await readFile(record, 'utf8')).toBe('invalid json');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
