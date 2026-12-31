import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { directory, save } from './history.mjs';
import { digest, entries, git, propose, revision } from './plan.mjs';

// P90 of positive first-parent changes after standalone first landed through
// 5bfcffb3. Raising this needs a reviewed change with a new measurement.
export const allowance = 184;
const testSource =
  /^(?:standalone\/test\/.*\.[mc]?js|mac\/Tests\/.*\.swift|(?:scripts|mac\/runner)\/.*\.test\.[mc]?js)$/;
export function growth(records) {
  let delta = 0;
  const paths = [];
  for (const item of records.split('\0').filter(Boolean)) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(item);
    if (!match) throw Error('Malformed numstat');
    const [, add, remove, path] = match;
    paths.push(path);
    if (!testSource.test(path)) continue;
    if (add === '-' || remove === '-') throw Error('Cannot count binary test source');
    delta += Number(add) - Number(remove);
  }
  return { delta, paths };
}

// Reuse only a deterministic analysis of immutable trees. Browser outcomes
// never exempt the working tree, release checks or hosted checks.
export function review(base, head, dir, now = Date.now()) {
  const inputs = [
    git('rev-parse', base + '^{tree}'),
    git('rev-parse', head + '^{tree}'),
    ...['review', 'plan'].map((name) =>
      digest(readFileSync(new URL('./' + name + '.mjs', import.meta.url)))
    ),
    git('--version'),
  ];
  const key = digest(JSON.stringify(inputs));
  const name = key + '.review';
  try {
    const cached = JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
    if (
      cached.key === key &&
      now >= cached.time &&
      now - cached.time < 86400000 &&
      cached.checksum === digest(JSON.stringify(cached.result)) &&
      Number.isInteger(cached.result.delta)
    )
      return { base, head, reused: true, ...cached.result };
  } catch {
    /* rebuild absent or damaged evidence */
  }
  const { delta, paths } = growth(
    git(
      'diff',
      '--numstat',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '-z',
      base,
      head,
      '--'
    )
  );
  const files = entries(head);
  const reason =
    JSON.stringify(entries(base)) !== JSON.stringify(files)
      ? 'inventory changed'
      : git('diff', '--no-renames', '--name-only', '--diff-filter=ADRTUXB', '-z', base, head, '--')
        ? 'structural change'
        : null;
  const proposal = propose(files, paths, null, reason);
  const result = { delta, paths, inventory: files.length, proposal };
  save(dir, name, { key, time: now, result, checksum: digest(JSON.stringify(result)) });
  return { base, head, reused: false, ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length === 3 && process.argv[2] === '--staged') {
    const { delta } = growth(git('diff', '--cached', '--no-renames', '--numstat', '-z', '--'));
    if (delta > allowance) {
      const why = process.env.VERITAS_TEST_GROWTH_REASON?.trim();
      if (!why) {
        console.error(
          'Net test growth of ' +
            delta +
            ' exceeds ' +
            allowance +
            '. Set VERITAS_TEST_GROWTH_REASON and record the reason in the PR.'
        );
        process.exitCode = 1;
      } else console.log('Test growth', delta, why);
    }
  } else {
    const { values } = parseArgs({
      options: {
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        history: { type: 'boolean' },
        reason: { type: 'string' },
      },
    });
    const dir = directory(),
      head = revision(values.head);
    if (values.history) {
      const base = revision(values.base || '0ac349d2be0e0d314b0fe37640146d1b2e897371');
      const commits = git('rev-list', '--reverse', '--first-parent', base + '..' + head)
        .split('\n')
        .filter(Boolean);
      if (
        (!commits.length && head !== base) ||
        (commits.length && revision(commits[0] + '^') !== base)
      )
        throw Error('Base must be on the first-parent chain');
      let left = base;
      for (const right of commits) {
        console.log(JSON.stringify(review(left, right, dir)));
        left = right;
      }
    } else {
      const base = revision(values.base || head + '^');
      const row = review(base, head, dir);
      const reason = values.reason?.trim();
      console.log(JSON.stringify({ ...row, allowance, reason }, null, 2));
      if (row.delta > allowance && !reason) {
        console.error(
          'Explain the new regression coverage with --reason and include it in the review.'
        );
        process.exitCode = 1;
      }
    }
  }
}
