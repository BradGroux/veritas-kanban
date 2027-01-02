// Differential runner for the existing, reviewed Node test registrations.
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, constants, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { command, expectedBrowser, inventory, recordsDemo, testSourceDigests } from './client-cases.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cwd = join(root, 'standalone');
const reporter = fileURLToPath(new URL('client-cases-report.mjs', import.meta.url));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const sandbox = [
  '/usr/bin/sandbox-exec', '-p',
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))',
];

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

function checkoutRevision() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  const revision = result.stdout?.trim();
  if (result.status !== 0 || !/^[a-f0-9]{40}$/.test(revision ?? '')) throw Error('Cannot identify checkout revision.');
  return revision;
}

function cleanCheckout() {
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', timeout: 10000 });
  if (status.status !== 0) throw Error('Cannot check candidate files.');
  return status.stdout === '';
}

async function binary(path, label) {
  if (!path || !isAbsolute(path)) throw Error(`Choose an absolute path to ${label}.`);
  const actual = await fs.realpath(path);
  if (!(await fs.stat(actual)).isFile()) throw Error(`Expected a regular ${label} executable.`);
  await fs.access(actual, constants.X_OK);
  return actual;
}

function isolatedEnv(home, temp) {
  return {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: home, CFFIXED_USER_HOME: home, TMPDIR: temp, XDG_CONFIG_HOME: home, XDG_STATE_HOME: home,
    LANG: 'en_US.UTF-8', TZ: 'UTC',
  };
}

function verifySandbox(env) {
  if (process.platform !== 'darwin') {
    throw Error('This runner requires the macOS loopback-only sandbox. Inventory works on other hosts.');
  }
  // The egress-denial probe targets a non-routable documentation address.
  const probe = `const net = require('node:net');
const server = net.createServer(s => s.end('local'));
server.listen(0, '127.0.0.1', () => {
  const local = net.connect(server.address().port, '127.0.0.1');
  local.on('data', chunk => {
    if (String(chunk) !== 'local') process.exit(2);
    local.destroy();
    server.close();
    const remote = net.connect(9, '192.0.2.1');
    remote.on('connect', () => process.exit(3));
    remote.on('error', e => process.exit(['EPERM', 'EACCES'].includes(e.code) ? 0 : 4));
    setTimeout(() => process.exit(5), 300);
  });
});`;
  const check = spawnSync(sandbox[0], [...sandbox.slice(1), process.execPath, '-e', probe],
    { env, cwd, timeout: 2000, encoding: 'utf8' });
  if (check.status !== 0) throw Error(`Loopback sandbox did not verify: ${check.error || check.stderr || check.status}`);
}

let group;
function stopGroup(signal) {
  if (!group) return;
  try {
    process.kill(-group, signal);
  } catch (error) {
    // macOS answers EPERM when every member has exited but one isn't reaped yet.
    if (error.code !== 'ESRCH' && !(error.code === 'EPERM' && finished(group))) throw error;
  }
}

function finished(id) {
  const list = spawnSync('/bin/ps', ['-axo', 'pgid=,stat='], { encoding: 'utf8', timeout: 5000 });
  return list.status === 0 && !list.stdout.split('\n').some(line => {
    const [member, state] = line.trim().split(/\s+/);
    return Number(member) === id && !state.startsWith('Z');
  });
}

async function invoke(argv, env, timeLimit) {
  const child = spawn(sandbox[0], [...sandbox.slice(1), process.execPath, ...argv], {
    cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  group = child.pid;
  let stdout = '';
  let stderr = '';
  let expired = false;
  let overflow = false;
  for (const [stream, append] of [[child.stdout, chunk => { stdout += chunk; }],
                                 [child.stderr, chunk => { stderr += chunk; }]]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      if (stdout.length + stderr.length > 1024 * 1024) {
        overflow = true;
        stopGroup('SIGKILL');
        return;
      }
      append(chunk);
    });
  }
  const timer = setTimeout(() => {
    expired = true;
    stopGroup('SIGKILL');
  }, timeLimit);
  try {
    return await new Promise((finish, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => finish({ status, signal, stdout, stderr, expired, overflow }));
    });
  } finally {
    clearTimeout(timer);
    stopGroup('SIGKILL');
    group = undefined;
  }
}

function matchResult(row, run, nativeAttempts, nativeServers, nativeCommands) {
  if (run.expired || run.overflow) return 'interrupted';
  const events = [];
  for (const line of run.stdout.split('\n').filter(Boolean)) {
    try { events.push(JSON.parse(line)); } catch { return 'report-invalid'; }
  }
  const exact = events.filter(event => event.level === 0 && event.name === row.name && event.line === row.line);
  if (exact.length !== 1) return 'unobserved';
  if (exact[0].skip || exact[0].todo || events.some(event => event.skip || event.todo)) return 'skipped';
  const observedSubtests = events.filter(event => event.level > 0 && event.type === 'test:pass');
  if (run.status !== 0 || exact[0].type !== 'test:pass') return 'fail';
  if (nativeAttempts === 0 || (row.evidence.server && nativeServers === 0)) return 'native-host-unobserved';
  if (row.evidence.nativeCli && nativeCommands === 0) return 'native-command-unobserved';
  if (observedSubtests.length !== row.subtests.length ||
      row.subtests.some(item => !observedSubtests.some(event => item.name === event.name && item.line === event.line))) {
    return 'subtests-unobserved';
  }
  return 'pass';
}

async function localTools(home, env, names) {
  const local = join(home, 'fixture-bin');
  await fs.mkdir(local, { mode: 0o700 });
  for (const tool of names) {
    let executable;
    for (const directory of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      executable = await binary(join(directory, tool), tool).catch(() => undefined);
      if (executable) break;
    }
    if (!executable) throw Error(`Install local ${tool} for this retained fixture.`);
    await fs.symlink(executable, join(local, tool));
  }
  env.PATH = local + ':' + env.PATH;
}

async function one(row, engine, runRoot, native, webkit, timeout, slides) {
  const home = await fs.mkdtemp(join(runRoot, 'case-'));
  const temp = join(home, 'tmp');
  await fs.mkdir(temp, { mode: 0o700 });
  const marker = join(home, 'native-invocations');
  try {
    const env = isolatedEnv(home, temp);
    if (engine === 'reference' && recordsDemo(row)) {
      await localTools(home, env, ['ffmpeg', 'ffprobe']);
    }
    if (row.evidence.nodeCommand && row.file === 'standalone/test/extract.test.js') {
      await localTools(home, env, ['python3', ...(row.evidence.browser && engine === 'reference' ? ['pdftotext'] : [])]);
    }
    const decks = join(home, 'decks');
    if (slides) {
      await fs.mkdir(decks, { mode: 0o700 });
      env.SLIDE_EVIDENCE = decks;
    }
    if (webkit) env.TEST_WEBKIT = webkit;
    if (row.evidence.fullTaskLinks) env.VK_ALL_TASK_LINKS = '1';
    if (engine === 'native') {
      const wrapper = join(home, 'vk');
      // The isolated fixture supplies its own local model. Respect an
      // explicit opt-out and leave every other server unconfigured.
      const script = `#!/bin/sh
if [ "$1" = serve ]; then
  for endpoint in "$VERITAS_HARNESS_URL" "$VERITAS_MODEL_URL" "$VERITAS_TEAM_MODEL_URL"; do
    case "$endpoint" in
      http://127.0.0.1:*) export VERITAS_NATIVE_LOOPBACK_CHAT="\${VERITAS_NATIVE_LOOPBACK_CHAT-1}" ;;
    esac
  done
  printf 'serve\\n' >> ${quote(marker)}
else
  printf 'cli\\n' >> ${quote(marker)}
fi
exec ${quote(native)} "$@"
`;
      await fs.writeFile(wrapper, script, { flag: 'wx', mode: 0o700 });
      env.VERITAS_TEST_NATIVE = wrapper;
      if (row.evidence.nativeCli) env.VERITAS_TEST_CLI = wrapper;
    }
    const argv = command(row).slice(1);
    argv.splice(1, 0, '--test-reporter', reporter);
    const results = await invoke(argv, env, timeout);
    const log = engine === 'native' ? await fs.readFile(marker, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    }) : null;
    const nativeServers = log === null ? null : log.split('\n').filter(line => line === 'serve').length;
    const nativeCommands = log === null ? null : log.split('\n').filter(line => line === 'cli').length;
    const nativeAttempts = log === null ? null : nativeServers + nativeCommands;
    const result = matchResult(row, results, nativeAttempts, nativeServers, nativeCommands);
    if (slides && result === 'pass') {
      const destination = join(slides, engine);
      await fs.mkdir(destination, { mode: 0o700 });
      for (const name of ['offline.pptx', 'team.pptx']) {
        const source = join(decks, name);
        const info = await fs.lstat(source);
        if (!info.isFile() || info.size < 10000 || info.size > 8 * 1024 * 1024) {
          throw Error('The explicit slide fixture did not produce a bounded regular presentation.');
        }
        await fs.copyFile(source, join(destination, name), constants.COPYFILE_EXCL);
      }
    }
    return { engine, result, nativeAttempts, nativeServers, nativeCommands, ...results,
      environment: { browser: expectedBrowser(row), isolation: 'macOS loopback-only', home: 'disposable' },
      argv: ['node', ...argv] };
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    native: { type: 'string' }, webkit: { type: 'string' }, case: { type: 'string', multiple: true },
    scope: { type: 'string' }, output: { type: 'string' }, timeout: { type: 'string', default: '180000' },
    slides: { type: 'string' }, 'reference-only': { type: 'boolean' }, 'native-only': { type: 'boolean' },
  } });
  if (!isAbsolute(values.output ?? '') || (!values.case?.length && !values.scope) || (values.case?.length && values.scope)) {
    throw Error('Use --native ABSOLUTE_VK --output NEW_ABSOLUTE_JSON with --case EXACT_ID or --scope paired|reference.');
  }
  if (values.scope && !['paired', 'reference'].includes(values.scope)) throw Error('Choose paired or reference scope.');
  const referenceOnly = values['reference-only'];
  const nativeOnly = values['native-only'];
  if (nativeOnly && (values.scope || referenceOnly || !values.native))
    throw Error('Use --native-only with --native and explicit --case values.');
  if (referenceOnly && (values.scope || values.native)) {
    throw Error('Use --reference-only with explicit --case values and no --native.');
  }
  const native = values.scope === 'reference' || referenceOnly ? null : await binary(values.native, 'vk');
  const webkit = values.webkit ? await binary(values.webkit, 'WebKit') : null;
  const timeout = Number(values.timeout);
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 600000) throw Error('Choose a case timeout of 1000 to 600000 milliseconds.');
  const revision = checkoutRevision();
  const clean = cleanCheckout();
  const sourceDigests = JSON.stringify(testSourceDigests());
  const report = inventory();
  if (JSON.stringify(report.sourceDigests) !== sourceDigests) throw Error('Test sources changed during discovery.');
  const referenceRunnable = row => !['todo', 'skipped', 'native-only', 'installed-provider', 'installed-archive'].includes(row.kind);
  const eligible = row => referenceOnly ? referenceRunnable(row)
    : values.scope === 'reference' ? row.kind !== 'paired' && referenceRunnable(row)
      : ['paired', 'native-only'].includes(row.kind);
  const selected = values.case ? values.case.map(id => {
    const row = report.cases.find(item => item.id === id);
    if (!row || !eligible(row)) throw Error(`Case is absent or requires a different fixture: ${id}`);
    return row;
  }) : report.cases.filter(eligible);
  if (new Set(selected.map(row => row.id)).size !== selected.length) throw Error('Case selection contains duplicates.');
  if (values.slides && (!isAbsolute(values.slides) || !native || selected.length !== 1 ||
      selected[0].file !== 'standalone/test/report-slides.test.js')) {
    throw Error('Use --slides NEW_ABSOLUTE_DIR with the single paired slide export case.');
  }
  const nativeSha256 = native ? await sha256(native) : null;
  const webkitSha256 = webkit ? await sha256(webkit) : null;
  const runRoot = await fs.mkdtemp(join(tmpdir(), 'veritas-differential-'));
  process.umask(0o077);
  let handle;
  const finish = () => { stopGroup('SIGKILL'); process.exitCode = 130; };
  process.on('SIGINT', finish);
  process.on('SIGTERM', finish);
  try {
    await fs.mkdir(join(runRoot, 'probe-tmp'), { mode: 0o700 });
    verifySandbox(isolatedEnv(runRoot, join(runRoot, 'probe-tmp')));
    handle = await fs.open(values.output, 'wx', 0o600);
    if (values.slides) await fs.mkdir(values.slides, { mode: 0o700 });
    await handle.write(JSON.stringify({ event: 'start', inventoryId: report.inventoryId, revision, clean,
      nativeSha256, webkitSha256, scope: values.scope ??
        (referenceOnly ? 'selected-reference' : nativeOnly ? 'selected-native' : 'selected'),
      selected: selected.map(row => row.id) }) + '\n');
    for (const row of selected) {
      if (process.exitCode === 130) break;
      const runs = [];
      if (row.profile === 'webkit' && !webkit) {
        runs.push({ result: 'blocked', reason: 'Supply a local --webkit executable.' });
      } else {
        const engine = row.profile === 'webkit' ? webkit : null;
        if (!nativeOnly && row.kind !== 'native-only') runs.push(await one(row, 'reference', runRoot, native, engine, timeout, values.slides));
        if (native && process.exitCode !== 130) runs.push(await one(row, 'native', runRoot, native, engine, timeout, values.slides));
      }
      const result = runs.every(run => run.result === 'pass') ? 'pass' : 'unverified';
      if (result !== 'pass' && process.exitCode !== 130) process.exitCode = 1;
      await handle.write(JSON.stringify({ event: 'case', id: row.id, result, runs }) + '\n');
    }
    if (native && await sha256(native) !== nativeSha256) {
      await handle.write(JSON.stringify({ event: 'invalid', reason: 'Native binary changed during verification.' }) + '\n');
      if (process.exitCode !== 130) process.exitCode = 1;
    }
    if (webkit && await sha256(webkit) !== webkitSha256) {
      await handle.write(JSON.stringify({ event: 'invalid', reason: 'WebKit executable changed during verification.' }) + '\n');
      if (process.exitCode !== 130) process.exitCode = 1;
    }
    if (checkoutRevision() !== revision || (clean && !cleanCheckout())) {
      await handle.write(JSON.stringify({ event: 'invalid', reason: 'Checkout changed during verification.' }) + '\n');
      if (process.exitCode !== 130) process.exitCode = 1;
    }
    if (JSON.stringify(testSourceDigests()) !== sourceDigests) {
      await handle.write(JSON.stringify({ event: 'invalid', reason: 'Test sources changed during verification.' }) + '\n');
      if (process.exitCode !== 130) process.exitCode = 1;
    }
    await handle.write(JSON.stringify({ event: 'end', completed: process.exitCode !== 130,
      exitCode: process.exitCode ?? 0 }) + '\n');
  } finally {
    await handle?.close();
    await fs.rm(runRoot, { recursive: true, force: true });
    process.off('SIGINT', finish);
    process.off('SIGTERM', finish);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
