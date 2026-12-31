#!/usr/bin/env node

import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

const binary = process.env.GITLEAKS_BIN || 'gitleaks';

let child;
let escalation;
let cancelled;

function cancel(signal) {
  cancelled ??= signal;
  if (!child || escalation) return;
  child.kill('SIGTERM');
  escalation = setTimeout(() => child?.kill('SIGKILL'), 1000);
  escalation.unref();
}
const interrupt = () => cancel('SIGINT');
const terminate = () => cancel('SIGTERM');
process.on('SIGINT', interrupt);
process.on('SIGTERM', terminate);

function runGitleaks(args, cwd) {
  return new Promise((resolve) => {
    child = execFile(binary, args, { cwd }, (error, _stdout, stderr) => {
      child = undefined;
      clearTimeout(escalation);
      escalation = undefined;
      resolve({ status: error ? error.code : 0, error, stderr });
    });
  });
}

function scanError(message, result) {
  if (result?.error?.code === 'ENOENT') {
    return new Error(
      message + '\nGitleaks binary not found at ' + binary + '. Install gitleaks or set GITLEAKS_BIN.'
    );
  }
  return new Error(result?.stderr ? message + '\n' + result.stderr.trim() : message);
}

function stageScannableSource(stagingDirectory) {
  const repositoryRoot = process.cwd();
  const listing = spawnSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: repositoryRoot, encoding: 'utf8' }
  );
  if (listing.status !== 0) throw scanError('Could not inventory Git-managed source files.', listing);
  for (const relativePath of listing.stdout.split('\0').filter(Boolean)) {
    const source = resolve(repositoryRoot, relativePath);
    const destination = resolve(stagingDirectory, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    const stats = lstatSync(source);
    if (stats.isSymbolicLink()) {
      writeFileSync(destination, readlinkSync(source));
    } else if (stats.isFile()) {
      copyFileSync(source, destination);
    }
  }
}

async function scan() {
  let sourceDirectory;
  let fixtureDirectory;
  try {
    sourceDirectory = mkdtempSync(join(tmpdir(), 'veritas-gitleaks-source-'));
    stageScannableSource(sourceDirectory);
    const repositoryScan = await runGitleaks(
      ['dir', '.', '--no-banner', '--redact=100', '--gitleaks-ignore-path', '.gitleaksignore'],
      sourceDirectory
    );
    if (cancelled) return;
    if (repositoryScan.status !== 0) {
      throw scanError(
        'Gitleaks found a secret outside the reviewed fingerprint baseline.',
        repositoryScan
      );
    }

    fixtureDirectory = mkdtempSync(join(tmpdir(), 'veritas-gitleaks-regression-'));
    const syntheticToken = ['sk', '_live_', '51Z9Y8X7W6V5U4T3S2Q1P0N9'].join('');
    writeFileSync(join(fixtureDirectory, 'new-secret.env'), `payment_token=${syntheticToken}\n`);
    const regressionScan = await runGitleaks(
      ['dir', '.', '--no-banner', '--redact=100', '--gitleaks-ignore-path', '/dev/null'],
      fixtureDirectory
    );
    if (cancelled) return;
    if (regressionScan.status !== 1) {
      throw scanError(
        `Gitleaks regression fixture was not rejected (expected exit 1, got ${String(regressionScan.status)}).`,
        regressionScan
      );
    }
  } finally {
    if (sourceDirectory) rmSync(sourceDirectory, { recursive: true, force: true });
    if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true });
  }
}

try {
  await scan();
  if (!cancelled)
    console.log('Gitleaks accepted the reviewed baseline and rejected a newly introduced test secret.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
}
if (cancelled) {
  console.error('Gitleaks scan cancelled.');
  process.exitCode = cancelled === 'SIGINT' ? 130 : 143;
}
