// Compare two stopped workspace trees before opening the restored database.
// Keep filenames, paths, file contents and digests out of the operator report.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function compare(left, right) {
  const [a, b] = await Promise.all([lstat(left), lstat(right)]);
  if (a.dev === b.dev && a.ino === b.ino) throw Error();
  if (a.isDirectory() && b.isDirectory()) {
    const entries = (await readdir(left)).sort();
    const restored = (await readdir(right)).sort();
    if (entries.length !== restored.length || entries.some((name, i) => name !== restored[i]))
      throw Error();
    let files = 0;
    for (const name of entries) files += await compare(join(left, name), join(right, name));
    return files;
  }
  if (!a.isFile() || !b.isFile() || a.nlink !== 1 || b.nlink !== 1 || a.size !== b.size)
    throw Error();
  if ((await digest(left)) !== (await digest(right))) throw Error();
  return 1;
}

const paths = process.argv.slice(2);
if (paths.length !== 2 || paths.some((p) => !p)) {
  console.error('Usage: node scripts/compare-64-restore.mjs OFFLINE_SOURCE RESTORED_COPY');
  process.exitCode = 1;
} else {
  try {
    const roots = paths.map((p) => resolve(p));
    for (const root of roots) if (!(await lstat(root)).isDirectory()) throw Error();
    const [a, b] = await Promise.all(roots.map((p) => realpath(p)));
    if (a === b || a.startsWith(b + sep) || b.startsWith(a + sep)) throw Error();
    const files = await compare(...roots);
    if (!files) throw Error();
    console.log(JSON.stringify({ matchedFiles: files }));
  } catch {
    console.error('Cannot confirm independent, matching offline copies. Check both trees privately.');
    process.exitCode = 1;
  }
}
