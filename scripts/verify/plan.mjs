import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const suite = join(root, 'standalone');
export const prefix = 'standalone/test/';
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const git = (...args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
export const revision = (ref) =>
  git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
export const inventory = () =>
  readdirSync(join(suite, 'test'))
    .filter((f) => f.endsWith('.test.js'))
    .sort();
export const changed = (base, head) =>
  git('diff', '--no-renames', '--name-only', '-z', base, head, '--').split('\0').filter(Boolean);
export const entries = (ref) =>
  git('ls-tree', '-r', '-z', '--name-only', ref, '--', prefix)
    .split('\0')
    .filter((f) => /^standalone\/test\/[^/]+\.test\.js$/.test(f))
    .map((f) => f.slice(prefix.length));

export function imports(files) {
  // Literal edges supplement observed reads. Neither is an exclusion proof.
  const edges = new Map();
  function scan(path) {
    if (edges.has(path)) return;
    const out = new Set();
    edges.set(path, out);
    if (!/\.[cm]?js$/.test(path)) return;
    const source = readFileSync(join(root, path), 'utf8');
    for (const [, spec] of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)["'](\.\.?\/[^"']+)["']/g
    )) {
      const dep = relative(root, resolve(root, dirname(path), spec))
        .split(sep)
        .join('/');
      if (dep.startsWith('../')) continue;
      out.add(dep);
      try {
        scan(dep);
      } catch {
        /* missing/generated imports never qualify a skip */
      }
    }
  }
  return Object.fromEntries(
    files.map((file) => {
      const seen = new Set();
      function visit(f) {
        if (seen.has(f)) return;
        seen.add(f);
        scan(f);
        for (const child of edges.get(f)) visit(child);
      }
      visit(prefix + file);
      return [file, [...seen].sort()];
    })
  );
}

export function propose(files, paths, dependencies, reason) {
  const full = (why) => ({ mode: 'full', reason: why, selected: files });
  if (reason || !paths.length) return full(reason || 'no changed paths');
  const reasons = new Map();
  const add = (file, why) => reasons.set(file, [...(reasons.get(file) || []), why]);
  for (const name of ['browser-fixture.test.js', 'access.test.js']) {
    if (!files.includes(name)) return full('missing fixed coverage');
    add(name, 'fixed');
  }
  for (const path of paths) {
    if (path.startsWith(prefix) && files.includes(path.slice(prefix.length))) {
      add(path.slice(prefix.length), path);
      continue;
    }
    if (!/^(standalone\/public\/|docs\/demo\/|docs\/v7\/demos\/)/.test(path))
      return full('shared or unknown input: ' + path);
    if (
      !files.every((f) => Array.isArray(dependencies?.[f]) && dependencies[f].includes(prefix + f))
    )
      return full('incomplete dependency records');
    const owners = files.filter((f) => dependencies[f].includes(path));
    if (path.startsWith('docs/') && files.includes('gallery.test.js'))
      owners.push('gallery.test.js');
    if (!owners.length) return full('no observed owner: ' + path);
    for (const file of new Set(owners)) add(file, path);
  }
  return {
    mode: 'shadow',
    selected: files.filter((f) => reasons.has(f)),
    reasons: Object.fromEntries(reasons),
  };
}

export function plan(files, ref, history, dirty) {
  try {
    const base = revision(ref),
      head = revision('HEAD');
    const paths = changed(base, head);
    const same = (id) => JSON.stringify(entries(id)) === JSON.stringify(files);
    const prior = history.find((h) => h.head === base && h.clean && h.success && h.complete);
    const unsafe = dirty
      ? 'dirty tree'
      : !same(base) || !same(head)
        ? 'inventory changed'
        : git(
              'diff',
              '--no-renames',
              '--name-only',
              '--diff-filter=ADRTUXB',
              '-z',
              base,
              head,
              '--'
            )
          ? 'path added, removed or changed type'
          : null;
    return { base, head, paths, ...propose(files, paths, prior?.dependencies, unsafe) };
  } catch {
    return propose(files, [], null, 'unavailable revision or inventory');
  }
}

export function schedule(files, history, proposal, seed = {}) {
  const scores = files.map((file) => {
    const rows = history
      .filter((h) => h.results[file])
      .slice(0, 7)
      .map((h) => h.results[file]);
    const durations = rows.map((r) => r.ms).sort((a, b) => a - b);
    const mid = Math.floor(durations.length / 2);
    const ms = durations.length
      ? (durations[mid] + durations[Math.floor((durations.length - 1) / 2)]) / 2
      : (seed[file] ?? 0);
    // Failures decay with each completed run. Always drain the full inventory.
    const risk = rows.reduce((sum, r, i) => sum + (r.failed ? 2 ** -i : 0), 0);
    return { file, ms, risk, affected: proposal.selected.includes(file) };
  });
  return scores.sort(
    (a, b) =>
      b.risk - a.risk ||
      Number(b.affected) - Number(a.affected) ||
      b.ms - a.ms ||
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  );
}
