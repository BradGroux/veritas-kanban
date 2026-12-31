import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compatible, directory, environment, records, save, schema } from './history.mjs';
import {
  git,
  imports,
  inventory,
  plan,
  prefix,
  propose,
  revision,
  schedule,
  suite,
} from './plan.mjs';

const { values: opts } = parseArgs({
  options: {
    workers: { type: 'string' },
    base: { type: 'string', default: 'HEAD^' },
    full: { type: 'boolean' },
    tap: { type: 'boolean' },
    plan: { type: 'boolean' },
  },
});
const workers = Number(
  opts.workers ?? Math.min(3, Math.max(1, Math.floor(availableParallelism() / 2)))
);
if (!Number.isSafeInteger(workers) || workers < 1) throw Error('Expected a positive worker count');
const files = inventory();
if (!files.length) throw Error('No standalone test files');
const start = Date.now();
const clean = () => !git('status', '--porcelain', '--untracked-files=all');
let dir,
  key,
  head,
  tree,
  snapshot,
  history = [],
  proposal;
try {
  dir = directory();
  key = environment(workers);
  head = revision('HEAD');
  tree = git('rev-parse', 'HEAD^{tree}');
  snapshot = clean();
  history = compatible(records(dir), key, files);
  proposal = plan(files, opts.base, history, !snapshot);
} catch (err) {
  console.error('No compatible evidence. Running all files.', err.message);
  dir = undefined;
}
if (opts.full || !proposal) {
  proposal = propose(files, [], null, opts.full ? 'forced full' : 'evidence unavailable');
  history = [];
}
let seed = {};
if (!opts.full) {
  try {
    const times = JSON.parse(readFileSync(new URL('./timings.json', import.meta.url), 'utf8'));
    if (files.every((f) => Number.isFinite(times[f]) && times[f] > 0)) seed = times;
  } catch {
    console.error('No timing seed. Continuing with the complete inventory.');
  }
}
const order = schedule(files, history, proposal, seed);
const frozen = { schema, start, key, head, tree, workers, proposal, order };
if (opts.plan) {
  console.log(JSON.stringify(frozen, null, 2));
} else {
  const scratch = mkdtempSync(join(tmpdir(), 'vk-check-'));
  try {
    save(scratch, 'plan', frozen);
    const id = start + '-' + process.pid;
    if (dir) {
      try {
        save(dir, id + '.plan', frozen);
      } catch {
        console.error('Cannot persist plan. Continuing with every test.');
        dir = undefined;
      }
    }
    const timer = join(scratch, 'time');
    const timed = existsSync('/usr/bin/time') && ['darwin', 'linux'].includes(process.platform);
    const args = [
      process.execPath,
      fileURLToPath(new URL('./worker.mjs', import.meta.url)),
      scratch,
      opts.tap ? 'tap' : 'spec',
    ];
    if (timed) args.unshift('/usr/bin/time', '-p', '-o', timer);
    const child = spawnSync(args.shift(), args, {
      cwd: suite,
      stdio: 'inherit',
      env: {
        ...process.env,
        VK_TEST_OBSERVE: scratch,
        NODE_COMPILE_CACHE: join(scratch, 'compile'),
      },
    });
    const wall = Date.now() - start;
    process.exitCode = child.status ?? 1;
    if (child.error) throw child.error;
    const read = (name) => JSON.parse(readFileSync(join(scratch, name + '.json'), 'utf8'));
    const outcome = read('outcome');
    const { results, cases, counts } = outcome;
    const complete =
      files.every((f) => results[f] && cases.some((c) => c.file === f)) &&
      counts.tests === cases.length &&
      !(counts.cancelled || counts.skipped || counts.todo);
    if (counts.failed || cases.some((c) => c.failed)) process.exitCode = 1;
    const missed = cases.filter((c) => c.failed && !proposal.selected.includes(c.file));
    if (missed.length) console.error('Shadow missed failures:', missed);
    if (!complete) {
      console.error('Incomplete evidence. Check the test inventory, skips and cancellations.');
      process.exitCode = 1;
    }
    if (dir) {
      const tracked = new Set(git('ls-files', '-z').split('\0'));
      const dependencies = imports(files);
      let observed = true;
      for (const file of files) {
        try {
          const reads = read(file).filter((path) => tracked.has(path));
          if (!reads.includes(prefix + file)) observed = false;
          dependencies[file] = [...new Set([...dependencies[file], ...reads])].sort();
        } catch {
          observed = false;
        }
      }
      const cpu = timed
        ? Object.fromEntries(
            [...readFileSync(timer, 'utf8').matchAll(/^(user|sys)\s+([\d.]+)/gm)].map(
              ([, k, v]) => [k, Number(v)]
            )
          )
        : {};
      save(dir, id + '.run', {
        ...frozen,
        ...outcome,
        complete,
        wall,
        missed,
        cpuSeconds: Number.isFinite(cpu.user + cpu.sys) ? cpu.user + cpu.sys : null,
        clean: snapshot && clean() && head === revision('HEAD') && key === environment(workers),
        success: process.exitCode === 0,
        dependencies: observed ? dependencies : null,
      });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
