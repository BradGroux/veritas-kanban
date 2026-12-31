import { execFileSync } from 'node:child_process';
import { release } from 'node:os';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, git, root, suite } from './plan.mjs';

export const schema = 1;
export function directory() {
  const dir = resolve(root, git('rev-parse', '--git-path', 'verification-v1'));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function save(dir, name, record) {
  const tmp = join(dir, randomUUID() + '.tmp');
  writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, join(dir, name + '.json'));
}

export function environment(workers) {
  const inputs = Object.entries(process.env)
    .filter(([k]) => /^(TEST_|NODE_|TZ$|LANG$|LC_|REX_|PLAYWRIGHT_)/.test(k))
    .sort();
  const hash = (path) => digest(readFileSync(path));
  const rex = process.env.TEST_REX;
  const channel = process.env.TEST_BROWSER || 'chrome';
  const chromeVersion =
    process.platform === 'darwin' && channel === 'chrome'
      ? execFileSync(
          '/usr/libexec/PlistBuddy',
          [
            '-c',
            'Print CFBundleShortVersionString',
            '/Applications/Google Chrome.app/Contents/Info.plist',
          ],
          { encoding: 'utf8' }
        ).trim()
      : null;
  return digest(
    JSON.stringify([
      schema,
      process.version,
      process.arch,
      process.platform,
      release(),
      workers,
      inputs,
      chromeVersion,
      process.env.TEST_WEBKIT && hash(process.env.TEST_WEBKIT),
      hash(join(suite, 'package-lock.json')),
      hash(join(suite, 'node_modules/playwright/package.json')),
      rex && hash(rex),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    ])
  );
}

export function records(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.run.json'))
    .sort()
    .reverse()
    .flatMap((file) => {
      try {
        const row = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        if (
          row.schema === schema &&
          Number.isFinite(row.wall) &&
          row.wall > 0 &&
          row.proposal &&
          Array.isArray(row.proposal.selected) &&
          Array.isArray(row.missed) &&
          Array.isArray(row.order) &&
          Array.isArray(row.cases) &&
          row.results &&
          Object.values(row.results).every(
            (r) => r && Number.isFinite(r.ms) && r.ms >= 0 && typeof r.failed === 'boolean'
          )
        )
          return [row];
      } catch {
        /* truncated records carry no evidence */
      }
      return [];
    });
}

export function compatible(rows, key, files, now = Date.now()) {
  return rows.filter(
    (r) =>
      r.key === key &&
      r.complete &&
      r.start <= now &&
      now - r.start < 30 * 86400000 &&
      files.length === Object.keys(r.results).length &&
      files.every((f) => Object.hasOwn(r.results, f))
  );
}
