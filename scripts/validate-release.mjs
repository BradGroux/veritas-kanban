#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyWebKit } from './native-ui/webkit-verify.mjs';
import { verifyNativeEvidence } from './native-ui/verify.mjs';
import { packageDigest } from './native-ui/contract.mjs';
import { loadMediaPublication, verifyPublishedMedia } from './docs-media/publication.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const packageFiles = [{ label: 'root', file: 'package.json' }];
const requiredFiles = [
  'CHANGELOG.md', 'README.md', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'mac/Veritas.icns', 'docs/README.md', 'docs/v7/JOURNEYS.md', 'docs/v7/STANDARDS.md',
  'docs/v7/demos/README.md', 'docs/v7/examples/AGENTS.md', 'docs/v7/examples/SKILL.md',
];
const requiredScripts = [
  'start', 'test', 'build:mac', 'verify:mac', 'test:release-format', 'test:release-native',
  'check:public-docs', 'check:catalog', 'check:security-gates', 'check:gitleaks', 'validate:release',
];

function releaseDocsForVersion(version) {
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);

  if (major === 7) {
    return [
      {
        label: '7 web and team setup',
        file: 'standalone/README.md',
        terms: [
          '## Run locally',
          '### Separate team installation',
          '## Scheduled workspace recovery',
        ],
      },
      {
        label: '7 Mac distribution',
        file: 'mac/README.md',
        terms: ['## Connect to a team', '## Distribution', 'Mac App Store', 'Developer ID'],
      },
      {
        label: '7 release notes',
        file: `docs/releases/v${version}.md`,
        terms: ['Coming from 6.4', 'Tailscale', 'Personal Board'],
      },
    ];
  }

  throw new Error(`Release document validation is not defined for major version ${major}.`);
}

const checks = [];

function usage() {
  console.log(`Usage: pnpm validate:release -- [options]

Options:
  --version <version>      Validate a specific version. Defaults to package.json version.
  --github                 Validate v<version> tag and stable GitHub release.
  --repo <owner/repo>      GitHub repository for --github. Defaults to package.json repository.
  --skip-build-output      Skip local dist artifact checks.
  --native-evidence <file> Candidate-bound packaged macOS evidence report.
  --native-app <path>      Exact .app verified by that report.
  --direct-zip <file>      7.x notarized GitHub download ZIP.
  --store-pkg <file>       7.x signed Mac App Store installer.
  --media-evidence <file>  Build-bound documentation publication manifest.
  --acceptance-comment <id>  Owner sign-off on #1950 for this commit and both packages.
  --source-only           Source preflight only; never release acceptance.
  --help                   Show this help text.
`);
}

function parseArgs(argv) {
  const options = {
    github: false,
    repo: undefined,
    skipBuildOutput: false,
    version: undefined,
    nativeEvidence: undefined,
    nativeApp: undefined,
    mediaEvidence: undefined,
    sourceOnly: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--') {
      continue;
    }

    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }

    if (arg === '--github') {
      options.github = true;
      continue;
    }

    if (arg === '--skip-build-output') {
      options.skipBuildOutput = true;
      continue;
    }

    if (arg === '--source-only') {
      options.sourceOnly = true;
      continue;
    }
    if (
      arg === '--acceptance-comment' ||
      arg === '--direct-zip' ||
      arg === '--store-pkg' ||
      arg === '--native-evidence' ||
      arg === '--native-app' ||
      arg === '--media-evidence'
    ) {
      const value = argv[++index];
      if (!value || value.startsWith('--')) {
        fail('CLI options', `${arg} requires a path`);
        continue;
      }
      const key = {
        '--native-evidence': 'nativeEvidence',
        '--native-app': 'nativeApp',
        '--store-pkg': 'storePkg',
        '--acceptance-comment': 'acceptanceComment',
        '--direct-zip': 'directZip',
        '--media-evidence': 'mediaEvidence',
      }[arg];
      options[key] = value;
      continue;
    }

    if (arg === '--version') {
      options.version = argv[index + 1];
      index += 1;
      continue;
    }

    if (arg.startsWith('--version=')) {
      options.version = arg.slice('--version='.length);
      continue;
    }

    if (arg === '--repo') {
      options.repo = argv[index + 1];
      index += 1;
      continue;
    }

    if (arg.startsWith('--repo=')) {
      options.repo = arg.slice('--repo='.length);
      continue;
    }

    fail('CLI options', `Unknown option: ${arg}`);
  }

  return options;
}

function record(status, name, detail = '') {
  checks.push({ status, name, detail });
}

function pass(name, detail = '') {
  record('pass', name, detail);
}

function fail(name, detail = '') {
  record('fail', name, detail);
}

function skip(name, detail = '') {
  record('skip', name, detail);
}

function check(name, condition, detail = '') {
  if (condition) {
    pass(name, detail);
  } else {
    fail(name, detail);
  }
}

function relativePath(file) {
  return path.join(rootDir, file);
}

async function readText(file) {
  return readFile(relativePath(file), 'utf8');
}

async function readJson(file) {
  return JSON.parse(await readText(file));
}

async function exists(file) {
  try {
    await access(relativePath(file), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: options.stdio ?? 'pipe',
  });

  if (result.error) {
    return {
      ok: false,
      status: 1,
      stdout: '',
      stderr: result.error.message,
    };
  }

  return {
    ok: result.status === 0,
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout.trim() : '',
    stderr: typeof result.stderr === 'string' ? result.stderr.trim() : '',
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeReleaseBody(value) {
  return value.replace(/\r\n?/g, '\n').trim();
}

export function releaseBodyFormattingIssues(value, options = {}) {
  const { compactLayout = true } = options;
  const issues = [];
  const shortProseBlocks = [];

  if (value.includes('\r')) {
    issues.push('contains carriage-return characters');
  }

  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  let inFence = false;
  let previousBlockLine;

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1;
    const trimmed = line.trim();
    const trimmedStart = line.trimStart();

    if (/^```/.test(trimmedStart)) {
      inFence = !inFence;
      previousBlockLine = undefined;
      shortProseBlocks.length = 0;
      continue;
    }

    if (inFence) continue;

    if (trimmed.length === 0) {
      previousBlockLine = undefined;
      continue;
    }

    if (/\s{2}$/.test(line)) {
      issues.push(`line ${lineNumber} uses a Markdown hard break`);
    }

    if (/<br\s*\/?>/i.test(line)) {
      issues.push(`line ${lineNumber} contains an explicit HTML line break`);
    }

    if (/\\[rn](?:\\[rn])?/.test(line)) {
      issues.push(`line ${lineNumber} contains a literal escaped line break`);
    }

    if (/^\s*>/.test(line)) {
      issues.push(`line ${lineNumber} uses a blockquote instead of a full-width block`);
    }

    const blockLine = {
      lineNumber,
      heading: /^\s*#{1,6}\s+/.test(line),
      nestedHeading: /^\s*#{3,6}\s+/.test(line),
      listItem: /^\s*(?:[-*+]|\d+\.)\s+/.test(line),
      tableRow: /^\s*\|.*\|\s*$/.test(line),
    };

    if (compactLayout && blockLine.nestedHeading) {
      issues.push(
        `line ${lineNumber} uses a nested heading that fragments the GitHub release layout`
      );
    }

    if (compactLayout && !blockLine.listItem && /^\*\*[^*]+\*\*\s+\S/.test(trimmed)) {
      issues.push(
        `line ${lineNumber} uses a bold-led prose block; use a Markdown list for parallel release items`
      );
    }

    if (compactLayout && blockLine.listItem && trimmed.length > 160) {
      issues.push(
        `line ${lineNumber} uses a long list item that will render with ragged hanging indentation; shorten it or use a full-width prose paragraph`
      );
    }

    const proseBlock =
      !blockLine.heading && !blockLine.listItem && !blockLine.tableRow && trimmed.length < 160;

    if (compactLayout && proseBlock) {
      shortProseBlocks.push(lineNumber);
      if (shortProseBlocks.length === 3) {
        issues.push(
          `lines ${shortProseBlocks.join(
            ', '
          )} form consecutive short prose blocks; combine them into full-width paragraphs`
        );
      }
    } else {
      shortProseBlocks.length = 0;
    }

    if (
      previousBlockLine &&
      !(previousBlockLine.listItem && blockLine.listItem) &&
      !(previousBlockLine.tableRow && blockLine.tableRow)
    ) {
      issues.push(
        `lines ${previousBlockLine.lineNumber}-${lineNumber} are not separated by a blank line`
      );
    }

    previousBlockLine = blockLine;
  }

  if (inFence) {
    issues.push('contains an unclosed fenced code block');
  }

  return issues;
}

function parseGithubRepo(repositoryUrl) {
  if (!repositoryUrl) return undefined;

  const match = repositoryUrl.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/);
  return match?.[1];
}

function printableDetail(detail) {
  return detail ? ` - ${detail}` : '';
}

export function storeListingIssues(worksheet) {
  const lines = worksheet.replaceAll('\r\n', '\n').split('\n');
  const labels = ['## Proposed listing', '**Subtitle**', '**Description**', '## Reviewer walkthrough'];
  const indices = labels.map((label) => lines.indexOf(label));
  for (const [i, index] of indices.entries()) {
    if (index < 0 || index !== lines.lastIndexOf(labels[i]) || (i && index <= indices[i - 1])) {
      return ['Missing, repeated or misplaced listing marker ' + labels[i]];
    }
  }
  const issues = [];
  for (const [i, field, limit] of [[1, 'Subtitle', 30], [2, 'Description', 4000]]) {
    const value = lines.slice(indices[i] + 1, indices[i + 1]).join('\n').trim();
    const count = [...value].length;
    if (!count || count > limit) issues.push(field + ' has ' + count + ' characters (1–' + limit + ')');
    if (field === 'Subtitle' && value.includes('\n')) issues.push('Subtitle spans multiple lines');
  }
  return issues;
}

export function remoteTagCommit(output, tagName) {
  const ref = `refs/tags/${tagName}`;
  const records = output
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/));
  const direct = records.filter(([, name]) => name === ref);
  const peeled = records.filter(([, name]) => name === `${ref}^{}`);
  if (direct.length !== 1 || peeled.length > 1) return undefined;
  const commit = (peeled[0] ?? direct[0])[0];
  return /^[a-f0-9]{40}$/.test(commit) ? commit : undefined;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const packages = [];

  for (const packageFile of packageFiles) {
    packages.push({
      ...packageFile,
      json: await readJson(packageFile.file),
    });
  }

  const rootPackage = packages.find((pkg) => pkg.label === 'root').json;
  const expectedVersion = options.version ?? rootPackage.version;
  const joint = expectedVersion.startsWith('7.');
  if (joint) {
    const web = await readJson('standalone/package.json');
    const lock = await readJson('standalone/package-lock.json');
    check(
      'Web package and frozen install match release',
      web.version === expectedVersion &&
        lock.version === expectedVersion &&
        lock.packages?.['']?.version === expectedVersion
    );
    check('Standalone web requires Node 24', web.engines?.node === '>=24');
    for (const script of ['start', 'test', 'accessibility', 'zoom']) {
      check(`Standalone web script exists: ${script}`, Boolean(web.scripts?.[script]));
    }
    const listing = storeListingIssues(await readText('mac/STORE.md'));
    check('Mac App Store listing field lengths', !listing.length, listing.join(', '));
    const info = await readText('mac/Info.plist');
    check(
      'Mac app version matches release',
      info.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ===
        expectedVersion
    );
    check(
      'Mac app has a separate bundle identifier',
      /<key>CFBundleIdentifier<\/key>\s*<string>io\.digitalmeld\.veritas\.mac<\/string>/.test(info)
    );
    for (const file of [
      'standalone/server.js',
      'standalone/public/index.html',
      'mac/Package.swift',
      'mac/Veritas.entitlements',
      'mac/package-lock.json',
      'mac/script/build_and_run.sh',
      'mac/script/assemble.mjs',
      'mac/script/package.sh',
      'mac/script/verify-distribution.sh',
      'mac/Sources/VeritasMac/Veritas.swift',
    ]) {
      check(`Joint release input: ${file}`, await exists(file));
    }
  }
  if (expectedVersion === '7.0.0') {
    try {
      const { reviewCriteria, reviewAdditionalCriteria } = await import('./release-criteria.mjs');
      const { reviewWorkstreams, workstreamQuery } = await import('./workstream-criteria.mjs');
      let acceptance, repository;
      if (options.acceptanceComment) {
        if (options.sourceOnly || !options.directZip || !options.storePkg ||
            !/^[1-9]\d*$/.test(options.acceptanceComment))
          throw Error('Final sign-off requires a comment ID and both packaged builds');
        const workstreams = run('gh', ['api', 'graphql', '-f', 'query=' + workstreamQuery]);
        if (!workstreams.ok) throw Error('Cannot read the three 7.0 workstreams');
        const response = JSON.parse(workstreams.stdout);
        repository = response.data?.repository;
        if (response.errors || !repository) throw Error('Incomplete 7.0 workstream response');
        const github = (endpoint) => {
          const result = run('gh', ['api', 'repos/BradGroux/veritas-kanban/issues/' + endpoint]);
          if (!result.ok) throw Error('Cannot read GitHub acceptance evidence');
          return JSON.parse(result.stdout);
        };
        const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');
        acceptance = {
          issue: github('1950'),
          readIssue: github,
          readEvidence: (id) => github('comments/' + id),
          comment: github('comments/' + options.acceptanceComment),
          revision: run('git', ['rev-parse', 'HEAD']).stdout,
          zip: await digest(options.directZip),
          pkg: await digest(options.storePkg),
        };
      }
      const count = reviewCriteria(
        await readFile(relativePath('docs/v7/release-criteria.csv'), 'utf8'),
        await readFile(relativePath('docs/v7/release-cases.csv'), 'utf8'),
        acceptance
      );
      const additional = reviewAdditionalCriteria(
        await readFile(relativePath('docs/v7/build-12-criteria.json'), 'utf8'),
        acceptance?.readIssue
      );
      const remaining = reviewWorkstreams(
        await readFile(relativePath('docs/v7/workstream-criteria.json'), 'utf8'),
        repository
      );
      const detail = count + ' original, ' + additional + ' build 12 and ' + remaining +
        ' workstream checklist entries and dependency links require verification';
      if (options.sourceOnly) {
        pass('7.0 acceptance inventory structure', detail);
        skip('7.0 acceptance review', 'source preflight only');
      } else {
        check('7.0 acceptance review', count === 0 && additional === 0 && remaining === 0, detail);
      }
    } catch (error) {
      fail('7.0 acceptance review', error.message);
    }
  }
  if (joint && !options.sourceOnly && (!options.directZip || !options.storePkg)) {
    fail('Joint Mac delivery', 'Both --direct-zip and --store-pkg are required');
  }
  if (options.sourceOnly) {
    check(
      'Source-only preflight does not consume candidate evidence',
      !options.nativeEvidence &&
        !options.nativeApp &&
        !options.mediaEvidence &&
        !options.directZip &&
        !options.storePkg,
      'Remove --source-only to validate a packaged candidate'
    );
    skip('Packaged macOS evidence', 'source-only preflight is not release acceptance');
  } else if (!options.nativeEvidence || !options.nativeApp) {
    fail(
      'Packaged macOS evidence',
      'Both --native-evidence and --native-app are required; --skip-build-output does not bypass this gate'
    );
  } else {
    const head = run('git', ['rev-parse', 'HEAD']);
    const tree = run('git', ['status', '--porcelain']);
    check(
      'Candidate checkout is clean',
      tree.ok && tree.stdout === '',
      'Native release evidence requires a clean candidate checkout'
    );
    try {
      if (!head.ok) throw new Error('Cannot resolve candidate commit');
      // Media may be committed after capture, but only a verified docs-only
      // delta may reuse native evidence for the original, unchanged app build.
      const media = !joint && options.mediaEvidence
        ? await loadMediaPublication({
            evidencePath: path.resolve(options.mediaEvidence),
            root: rootDir,
            publicationCommit: head.stdout,
          })
        : undefined;
      if (joint && options.directZip && options.storePkg) {
        const result = run('bash', [
          'mac/script/verify-distribution.sh',
          path.resolve(options.nativeApp),
          path.resolve(options.directZip),
          path.resolve(options.storePkg),
          media?.capture.commit ?? head.stdout,
          expectedVersion,
        ]);
        check(
          'Joint Mac delivery',
          result.ok,
          result.ok ? result.stdout : result.stderr || 'Package verification failed'
        );
      }
      // Keep historical diagnostics, but never accept Electron evidence for SwiftUI.
      if (joint && JSON.parse(await readFile(options.nativeEvidence, 'utf8')).schema === 'packaged-macos-ui-conformance/v1') {
        const diagnostics = await verifyNativeEvidence({
          evidencePath: path.resolve(options.nativeEvidence), appPath: path.resolve(options.nativeApp),
          commit: head.stdout, version: expectedVersion,
        });
        throw new Error(['SwiftUI capture required', ...diagnostics].join('; '));
      }
      const errors = joint ? await verifyWebKit({
        root: rootDir, native: options.nativeEvidence, app: path.resolve(options.nativeApp),
        commit: head.stdout, version: expectedVersion,
      }) : await verifyNativeEvidence({
        evidencePath: path.resolve(options.nativeEvidence),
        appPath: path.resolve(options.nativeApp),
        commit: media?.capture.commit ?? head.stdout,
        version: expectedVersion,
      });
      check('Packaged macOS evidence', errors.length === 0, errors.join('; ') || head.stdout);
    } catch (error) {
      fail('Packaged macOS evidence', error.message);
    }
  }
  if (options.sourceOnly) {
    skip('Documentation media freshness', 'source-only preflight is not release acceptance');
  } else if (!options.mediaEvidence || !options.nativeApp) {
    fail(
      'Documentation media freshness',
      '--media-evidence and --native-app are required; a browser capture or source preflight cannot bypass this gate'
    );
  } else {
    try {
      const head = run('git', ['rev-parse', 'HEAD']);
      if (joint) {
        if (!head.ok || !options.nativeEvidence) throw new Error('Missing documentation publication manifest or native capture');
        await verifyWebKit({
          root: rootDir, native: options.nativeEvidence, app: path.resolve(options.nativeApp),
          media: options.mediaEvidence, commit: head.stdout, version: expectedVersion,
        });
        check('Documentation media freshness', true, head.stdout);
      } else {
      const tracked = run('git', ['ls-files', '-z', '--', 'README.md', 'docs']);
      if (!head.ok || !tracked.ok)
        throw new Error('Cannot resolve candidate commit or maintained documentation inventory');
      const maintainedContents = [];
      for (const file of tracked.stdout.split('\0').filter(Boolean)) {
        const bytes = await readFile(path.join(rootDir, file));
        if (!bytes.includes(0)) maintainedContents.push([file, bytes.toString('utf8')]);
      }
      const publication = await loadMediaPublication({
        evidencePath: path.resolve(options.mediaEvidence),
        root: rootDir,
        publicationCommit: head.stdout,
      });
      const errors = await verifyPublishedMedia({
        evidencePath: path.resolve(options.mediaEvidence),
        root: rootDir,
        expected: {
          commit: publication.capture.commit,
          publicationCommit: head.stdout,
          version: expectedVersion,
          packageDigest: await packageDigest(path.resolve(options.nativeApp)),
        },
        maintainedContents,
      });
      check('Documentation media freshness', errors.length === 0, errors.join('; ') || head.stdout);
      }
    } catch (error) {
      fail('Documentation media freshness', error.message);
    }
  }
  const requiredReleaseDocs = releaseDocsForVersion(expectedVersion);
  const releaseBodyFile = `docs/releases/v${expectedVersion}.md`;
  const releaseBodyExists = await exists(releaseBodyFile);
  const releaseBody = releaseBodyExists ? await readText(releaseBodyFile) : '';
  const releaseVersionParts = expectedVersion
    .split(/[+-]/, 1)[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10));
  const compactReleaseLayout =
    releaseVersionParts[0] > 6 ||
    (releaseVersionParts[0] === 6 &&
      (releaseVersionParts[1] > 0 ||
        (releaseVersionParts[1] === 0 && releaseVersionParts[2] >= 2)));
  const releaseBodyIssues = releaseBodyExists
    ? releaseBodyFormattingIssues(releaseBody, { compactLayout: compactReleaseLayout })
    : [];

  check(
    'Release version is valid semver',
    /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(expectedVersion),
    expectedVersion
  );

  for (const packageFile of requiredFiles) {
    check(`Required file exists: ${packageFile}`, await exists(packageFile));
  }

  check('Reviewed GitHub release body exists', releaseBodyExists, releaseBodyFile);
  check(
    'GitHub release body uses full-width Markdown blocks',
    releaseBodyExists && releaseBodyIssues.length === 0,
    releaseBodyIssues.slice(0, 3).join('; ') || releaseBodyFile
  );

  check('Root version matches release', rootPackage.version === expectedVersion);

  check(
    'packageManager pins pnpm',
    /^pnpm@\d+\.\d+\.\d+$/.test(rootPackage.packageManager ?? ''),
    rootPackage.packageManager ?? 'not declared'
  );

  check(
    'Node engine targets Node 24 or newer',
    /^>=24\b/.test(rootPackage.engines?.node ?? ''),
    rootPackage.engines?.node ?? 'not declared'
  );

  for (const scriptName of requiredScripts) {
    check(
      `Required package script exists: ${scriptName}`,
      typeof rootPackage.scripts?.[scriptName] === 'string',
      rootPackage.scripts?.[scriptName] ?? 'missing'
    );
  }

  const readme = await readText(joint ? 'standalone/README.md' : 'README.md');
  check(
    'README version badge matches release version',
    new RegExp(`version-${escapeRegex(expectedVersion)}-blue\\.svg`).test(readme),
    `expected badge version ${expectedVersion}`
  );

  const changelog = await readText('CHANGELOG.md');
  check(
    'CHANGELOG has a release heading',
    new RegExp(
      `^## \\[${escapeRegex(expectedVersion)}\\](?:\\s+-\\s+\\d{4}-\\d{2}-\\d{2})?$`,
      'm'
    ).test(changelog),
    `expected ## [${expectedVersion}]`
  );

  for (const doc of requiredReleaseDocs) {
    const docExists = await exists(doc.file);
    check(`Required release doc exists: ${doc.label}`, docExists, doc.file);
    if (!docExists) continue;

    const content = await readText(doc.file);
    for (const term of doc.terms) {
      check(
        `Required release doc section exists: ${doc.label} -> ${term}`,
        content.includes(term),
        doc.file
      );
    }
  }

  if (joint && options.sourceOnly) {
    skip('Local build output validation', 'source-only preflight accepts no packaged app');
  } else if (options.skipBuildOutput) {
    skip('Local build output validation', 'skipped by --skip-build-output');
  } else if (joint) {
    for (const file of [
      'Contents/MacOS/VeritasMac',
      'Contents/Resources/Personal.html',
      'Contents/Info.plist',
    ]) {
      check(
        `Packaged 7.0 output: ${file}`,
        Boolean(options.nativeApp) &&
          (await exists(path.relative(rootDir, path.resolve(options.nativeApp, file))))
      );
    }
  }

  if (options.github) {
    const tagName = `v${expectedVersion}`;
    const repo = options.repo ?? parseGithubRepo(rootPackage.repository?.url);

    check(
      'GitHub repository resolved',
      typeof repo === 'string' && repo.length > 0,
      repo ?? 'missing'
    );

    const localTag = run('git', ['tag', '--list', tagName]);
    check(
      `Local git tag exists: ${tagName}`,
      localTag.ok && localTag.stdout.split('\n').includes(tagName),
      localTag.ok && localTag.stdout ? tagName : localTag.stderr || 'not found'
    );

    const remoteTag = run('git', [
      'ls-remote',
      '--tags',
      'origin',
      `refs/tags/${tagName}`,
      `refs/tags/${tagName}^{}`,
    ]);
    check(
      `Origin git tag exists: ${tagName}`,
      remoteTag.ok && remoteTag.stdout.includes(`refs/tags/${tagName}`),
      remoteTag.ok && remoteTag.stdout ? 'origin' : remoteTag.stderr || 'not found'
    );
    const candidateHead = run('git', ['rev-parse', 'HEAD']);
    check(
      `Origin release tag matches candidate: ${tagName}`,
      candidateHead.ok &&
        remoteTag.ok &&
        remoteTagCommit(remoteTag.stdout, tagName) === candidateHead.stdout,
      'The destination tag must resolve to the verified checkout commit'
    );

    if (repo) {
      const release = run('gh', [
        'release',
        'view',
        tagName,
        '--repo',
        repo,
        '--json',
        'body,isDraft,isPrerelease,name,tagName,url',
      ]);

      if (release.ok) {
        const releaseJson = JSON.parse(release.stdout);
        check(
          `GitHub release exists: ${tagName}`,
          releaseJson.tagName === tagName,
          releaseJson.url ?? releaseJson.name ?? ''
        );
        check(
          `GitHub release is published: ${tagName}`,
          releaseJson.isDraft === false,
          `isDraft=${releaseJson.isDraft}`
        );
        check(
          `GitHub release is stable: ${tagName}`,
          releaseJson.isPrerelease === false,
          `isPrerelease=${releaseJson.isPrerelease}`
        );
        check(
          `GitHub release body matches ${releaseBodyFile}`,
          releaseBodyExists &&
            normalizeReleaseBody(releaseJson.body ?? '') === normalizeReleaseBody(releaseBody),
          releaseBodyFile
        );
      } else {
        fail(`GitHub release exists: ${tagName}`, release.stderr || 'gh release view failed');
      }
    }
  } else {
    skip('Git tag and GitHub release validation', 'pass --github to verify remote release state');
  }

  const labels = {
    fail: 'FAIL',
    pass: 'PASS',
    skip: 'SKIP',
  };

  console.log(
    `\n${options.sourceOnly ? 'Source preflight' : 'Release validation'} for ${expectedVersion}\n`
  );

  for (const item of checks) {
    console.log(`${labels[item.status]} ${item.name}${printableDetail(item.detail)}`);
  }

  const failures = checks.filter((item) => item.status === 'fail');
  if (failures.length > 0) {
    console.error(`\nRelease validation failed: ${failures.length} check(s) failed.`);
    process.exit(1);
  }

  console.log(
    options.sourceOnly
      ? '\nSource preflight passed. Packaged, installed, signing, documentation-media, and publication acceptance are not established.'
      : '\nRelease validation passed. Installed-app, signing, media visual/playback review, and publication acceptance require their separate evidence.'
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
