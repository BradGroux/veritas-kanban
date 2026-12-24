// Run from a checkout with the v6.4.0 tag. Shallow source bundles omit it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdownHeadingIds } from './markdown-fragments.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const files = git('ls-tree', '-rz', '--name-only', 'v6.4.0')
  .split('\0')
  .filter((file) => /\.md$/i.test(file));
const pages = new Map(
  files.map((file) => {
    const original = git('show', 'v6.4.0:' + file);
    const path = posix.join(root, file);
    return [
      file,
      {
        original,
        oldIds: markdownHeadingIds(original),
        currentIds: markdownHeadingIds(existsSync(path) ? readFileSync(path, 'utf8') : ''),
      },
    ];
  })
);

let checked = 0;
const missing = new Set();
for (const [file, { original }] of pages) {
  // Check same-page and cross-page inline links against the original destination.
  for (const [, relative, fragment] of original.matchAll(/\]\(([^()#\s]*)#([^\s)]+)\)/g)) {
    const target = relative ? posix.join(posix.dirname(file), decodeURIComponent(relative)) : file;
    const page = pages.get(target);
    if (!page) continue;
    const id = decodeURIComponent(fragment);
    if (!page.oldIds.has(id)) continue;
    checked++;
    if (!page.currentIds.has(id)) missing.add(target + '#' + id);
  }
}
console.log(`Checked ${checked} section links across ${files.length} Markdown files from 6.4.`);
if (missing.size) throw new Error('Missing bookmarks\n' + [...missing].sort().join('\n'));
if (checked !== 299 || files.length !== 220) throw new Error('Unexpected 6.4 inventory');
