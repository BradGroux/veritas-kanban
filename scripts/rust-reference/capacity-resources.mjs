// Local tier measurements for the team and planning fixtures.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const sampleIntervalMs = 250;
let measuring = false;

function cpuMilliseconds(time) {
  // Darwin reports MM:SS.hh and Linux reports [days-]HH:MM:SS.
  const [days, clock] = time.includes('-') ? time.split('-') : [0, time];
  const seconds = clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return Math.round((Number(days) * 86400 + seconds) * 1000);
}

async function processTree() {
  const probe = exec('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'time=', '-o', 'rss=', '-o', 'lstart='], {
    env: { LC_ALL: 'C' },
    timeout: 2000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const { stdout } = await probe;
  let driver;
  const children = new Map();
  for (const line of stdout.trim().split('\n')) {
    const [pid, parent, time, rss, ...start] = line.trim().split(/\s+/);
    if (Number(pid) === probe.child.pid) continue;
    const row = { pid: Number(pid), identity: pid + ':' + start.join(' '), cpu: cpuMilliseconds(time), rss: Number(rss) };
    if (!row.pid || !Number.isFinite(row.cpu) || !Number.isFinite(row.rss) || !start.length) {
      throw Error('Invalid process observation');
    }
    if (row.pid === process.pid) driver = row;
    const siblings = children.get(Number(parent)) ?? [];
    siblings.push(row);
    children.set(Number(parent), siblings);
  }
  if (!driver) throw Error('Test driver was absent from the process observation');

  const tree = [driver];
  for (const parent of tree) {
    tree.push(...(children.get(parent.pid) ?? []));
  }
  return tree;
}

const rounded = (ms) => Math.round(ms * 1000) / 1000;

export async function measureTier(run) {
  if (measuring) throw Error('A capacity tier is already being measured in this process');
  if (!['darwin', 'linux'].includes(process.platform)) throw Error('Resource measurement requires macOS or Linux');
  measuring = true;

  const samples = [];
  const cpuByProcess = new Map();
  let descendantCpu = 0;
  let failedSamples = 0;
  let peakRss = 0;
  let peakCount = 0;
  let pending;
  let timer;

  async function sample(elapsedMs) {
    let tree;
    try {
      tree = await processTree();
    } catch {
      failedSamples++;
      return;
    }
    const rssKiB = tree.reduce((sum, row) => sum + row.rss, 0);
    peakRss = Math.max(peakRss, rssKiB);
    peakCount = Math.max(peakCount, tree.length);
    for (const row of tree.slice(1)) {
      const previous = cpuByProcess.get(row.identity) ?? 0;
      if (samples.length) descendantCpu += Math.max(0, row.cpu - previous);
      cpuByProcess.set(row.identity, Math.max(previous, row.cpu));
    }
    samples.push({
      elapsedMs: rounded(elapsedMs),
      rssKiB,
      processCount: tree.length,
      descendantCpuMs: descendantCpu,
    });
  }

  try {
    await sample(0);
    const started = performance.now();
    const driverStart = process.cpuUsage();
    timer = setInterval(() => {
      if (pending) return;
      pending = sample(performance.now() - started).finally(() => { pending = undefined; });
    }, sampleIntervalMs);
    timer.unref();

    const result = await run();
    const wallMs = rounded(performance.now() - started);
    const usage = process.cpuUsage(driverStart);
    const driverCpuMs = (usage.user + usage.system) / 1000;
    clearInterval(timer);
    await pending;
    await sample(wallMs);

    return {
      ...result,
      resources: {
        scope: 'test driver and its live local descendants; excludes the ps sampler',
        limitations: 'Child CPU and RSS are sampled. Short-lived or reparented children and brief RSS peaks may be missed. Shared pages are counted in each process RSS. Driver CPU includes sampler bookkeeping.',
        wallMs,
        driverCpuMs,
        sampledDescendantCpuMs: samples.length > 1 ? descendantCpu : null,
        sampledTreeCpuMs: samples.length > 1 ? rounded(driverCpuMs + descendantCpu) : null,
        sampledPeakTreeRssKiB: samples.length ? peakRss : null,
        peakProcessCount: samples.length ? peakCount : null,
        sampleIntervalMs,
        successfulSamples: samples.length,
        failedSamples,
        samples,
      },
    };
  } finally {
    clearInterval(timer);
    await pending;
    measuring = false;
  }
}
