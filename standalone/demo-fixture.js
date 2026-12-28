import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { spec } from './demo-plan.js';
const asset = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.(html|css|js|svg|png|woff2)$/);
const manifest = spec
  .pick({ start: true, environment: true, fixture: true, width: true, height: true })
  .extend({
    version: z.literal(1),
    fictional: z.literal(true),
    entry: asset.regex(/\.html$/),
    files: z.array(asset).min(1).max(100),
  });
async function read(path, limit) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > limit)
      throw Error('Choose regular files under the size limit.');
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await fd.read(buffer);
    if (bytesRead !== stat.size || stat.size !== (await fd.stat()).size)
      throw Error('The test files changed. Open them again.');
    return buffer;
  } finally {
    await fd.close();
  }
}
// Only names explicitly declared by the author. Never serve a directory or an existing profile.
export async function testApp(path, values = {}, theme = 'light') {
  const file = resolve(path);
  const parsed = manifest.safeParse(JSON.parse(await read(file, 65536)));
  if (!parsed.success) throw Error('Check the fictional test app manifest and file names.');
  const { files: names, entry, fictional, ...config } = parsed.data;
  if (!names.includes(entry) || new Set(names).size !== names.length)
    throw Error('List each file once, including the starting page.');
  const files = new Map();
  let remaining = 20 * 1024 * 1024;
  for (const name of names) {
    const data = await read(join(dirname(file), name), remaining);
    remaining -= data.length;
    files.set('/' + name, data);
  }
  return { ...config, entry: '/' + entry, files, theme, values };
}
