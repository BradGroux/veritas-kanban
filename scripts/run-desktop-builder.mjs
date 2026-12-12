#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(rootDir, 'desktop');
const requireFromDesktop = createRequire(path.join(desktopDir, 'package.json'));

function resolveElectronBuilderCli() {
  try {
    return requireFromDesktop.resolve('electron-builder/cli.js');
  } catch (error) {
    throw new Error(
      [
        'Unable to resolve electron-builder from the desktop package dependency graph.',
        'Run `CI=true pnpm install --frozen-lockfile` from the repository root, then retry the desktop packaging command.',
        error instanceof Error ? error.message : String(error),
      ].join('\n'),
      { cause: error }
    );
  }
}

// Check the installed consumers because incremental installs can retain unpatched files.
function verifyTarConsumers(builderCli) {
  const builder = createRequire(builderCli);
  const appBuilder = createRequire(builder.resolve('app-builder-lib'));
  const rebuild = createRequire(appBuilder.resolve('@electron/rebuild'));
  const nodeGyp = createRequire(rebuild.resolve('node-gyp'));
  const postimages = {
    './install.js': '3fda0a2b9f289a75c5f76790537b6970a3d81107e284da5b46cf52591a1fea9f',
    '../gyp/pylib/gyp/generator/make.py': '98c1491eaacbaa8a0657490b6e8127c67584cf5dbf48f8682762d00ac09df97b',
  };
  const versionsMatch = [appBuilder, nodeGyp].every(
    (consumer) => consumer('tar/package.json').version === '8.0.5'
  );
  const adapterMatches = Object.entries(postimages).every(([file, expected]) => {
    const bytes = readFileSync(nodeGyp.resolve(file));
    return createHash('sha256').update(bytes).digest('hex') === expected;
  });
  if (!versionsMatch || !adapterMatches) {
    throw new Error(
      'Desktop tooling does not match the qualified tar 8 consumers. Use a clean frozen install before packaging.'
    );
  }
}

const cli = resolveElectronBuilderCli();
verifyTarConsumers(cli);
const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: desktopDir,
  env: process.env,
  stdio: 'inherit',
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
