// Compare two stopped workspace trees before opening the restored database.
// Keep filenames, paths, file contents and digests out of the operator report.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function compare(left, right, relative, inventory) {
  const [a, b] = await Promise.all([lstat(left), lstat(right)]);
  if (a.dev === b.dev && a.ino === b.ino) throw Error();
  if (a.isDirectory() && b.isDirectory()) {
    const entries = (await readdir(left)).sort();
    const restored = (await readdir(right)).sort();
    if (entries.length !== restored.length || entries.some((name, i) => name !== restored[i]))
      throw Error();
    inventory.update(JSON.stringify(['directory', relative]) + '\n');
    let files = 0;
    for (const name of entries)
      files += await compare(join(left, name), join(right, name), [...relative, name], inventory);
    return files;
  }
  if (!a.isFile() || !b.isFile() || a.nlink !== 1 || b.nlink !== 1 || a.size !== b.size)
    throw Error();
  const hash = await digest(left);
  if (hash !== (await digest(right))) throw Error();
  inventory.update(JSON.stringify(['file', relative, a.size, hash]) + '\n');
  return 1;
}

export async function compareOfflineTrees(left, right) {
  const roots = [left, right].map((value) => resolve(value));
  for (const root of roots) if (!(await lstat(root)).isDirectory()) throw Error();
  const [a, b] = await Promise.all(roots.map((root) => realpath(root)));
  if (a === b || a.startsWith(b + sep) || b.startsWith(a + sep)) throw Error();
  const inventory = createHash('sha256');
  const matchedFiles = await compare(a, b, [], inventory);
  if (!matchedFiles) throw Error();
  return { matchedFiles, sha256: inventory.digest('hex') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (paths.length !== 2 || paths.some((p) => !p)) {
    console.error('Usage: node scripts/compare-64-restore.mjs OFFLINE_SOURCE RESTORED_COPY');
    process.exitCode = 1;
  } else {
    try {
      const { matchedFiles } = await compareOfflineTrees(...paths);
      console.log(JSON.stringify({ matchedFiles }));
    } catch {
      console.error(
        'Cannot confirm independent, matching offline copies. Check both trees privately.'
      );
      process.exitCode = 1;
    }
  }
}
