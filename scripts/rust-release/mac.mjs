// Collect only from installed signed channels. Offline preflight validates the
// frozen receipts. Sign-off rechecks package identity without launching an app.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from '../../mac/script/inspect-signed.mjs';
import { verifyPersonal } from '../../mac/script/verify-personal.mjs';
import { fileDigest, packageDigest } from '../native-ui/contract.mjs';
import { verifyWebKit } from '../native-ui/webkit-verify.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = (name) => join(root, 'mac/script', name);
const channels = ['direct', 'testflight'];
const digest = /^[a-f0-9]{64}$/;
const version = '7.0.0';

export function validate(report, revision, directZip, storePkg) {
  assert.equal(report.schema, 'veritas-signed-mac/v1');
  assert.deepEqual(report.packages, { directZip, storePkg });
  verifyPersonal(report.personal, revision, report.build);
  assert.match(report.capture, digest);
  assert.deepEqual(Object.keys(report.installed).sort(), channels);
  for (const channel of channels) {
    const app = report.installed[channel];
    assert.match(app.sha256, digest);
    assert.deepEqual(app, {
      sha256: app.sha256,
      revision,
      build: report.build,
      channel,
      links: 855,
    });
  }
  assert.notEqual(report.installed.direct.sha256, report.installed.testflight.sha256);
}

async function identify(revision, zip, pkg, native, direct, testflight) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  const installed = {};
  let build;
  for (const [index, channel] of channels.entries()) {
    const app = [direct, testflight][index];
    const identity = inspect(app, channel === 'testflight');
    build ??= identity.build;
    assert.equal(identity.build, build);
    assert.equal(identity.commit, revision);
    // The 7.0 app embeds its Rust library and ships no helper executable.
    assert.deepEqual(readdirSync(join(app, 'Contents/MacOS')), ['VeritasMac']);
    installed[channel] = { channel, revision, build, sha256: await packageDigest(app) };
  }
  execFileSync(
    '/bin/bash',
    [script('verify-distribution.sh'), direct, zip, pkg, revision, version],
    { timeout: 300000, stdio: 'pipe' }
  );
  assert.deepEqual(
    await verifyWebKit({ root, app: direct, version, commit: revision, native }),
    []
  );
  const packages = { directZip: await fileDigest(zip), storePkg: await fileDigest(pkg) };
  return {
    schema: 'veritas-signed-mac/v1',
    build,
    installed,
    packages,
    capture: await fileDigest(native),
  };
}

if (import.meta.main) {
  const [mode, revision, ...args] = process.argv.slice(2);
  if (mode === 'preflight') {
    validate(JSON.parse(readFileSync(0, 'utf8')), revision, ...args);
  } else {
    assert.ok(['collect', 'signoff'].includes(mode) && args.length === 5);
    const files = args.map((file) => resolve(file));
    const report = await identify(revision, ...files);
    const apps = files.slice(3);
    if (mode === 'collect') {
      const run = (name, ...params) =>
        execFileSync(process.execPath, [script(name), ...params], {
          encoding: 'utf8',
          timeout: 1200000,
        });
      report.personal = JSON.parse(
        run('verify-personal.mjs', revision, String(report.build), ...apps)
      );
      for (const [index, channel] of channels.entries()) {
        const output = run(
          'verify-projects.mjs',
          channel,
          apps[index],
          revision,
          '--all-project-links'
        );
        assert.ok(output.includes('Verified 855 native task links across all nine presets.'));
        assert.equal(await packageDigest(apps[index]), report.installed[channel].sha256);
        report.installed[channel].links = 855;
      }
      validate(report, revision, report.packages.directZip, report.packages.storePkg);
      console.log(JSON.stringify(report));
    } else {
      const original = JSON.parse(readFileSync(0, 'utf8'));
      validate(original, revision, report.packages.directZip, report.packages.storePkg);
      for (const channel of channels)
        report.installed[channel].links = original.installed[channel].links;
      assert.deepEqual({ ...report, personal: original.personal }, original);
    }
  }
}
