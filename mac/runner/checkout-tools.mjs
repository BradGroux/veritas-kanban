// Private stdio child of Buzz Agent. The runner owns the isolated checkout.
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { isUtf8 } from 'node:buffer';

const root = await realpath(process.argv[2]);
if (root !== (await realpath('.')) || root === '/') throw Error('Unexpected checkout');
const limit = 512 * 1024;
const path = { type: 'string', description: 'Relative to the checkout root' };
const tools = [
  ['list_files', 'List one directory. Omit path for the checkout root.', { path }, []],
  ['read_file', 'Read one UTF-8 text file.', { path }, ['path']],
  [
    'write_file',
    'Write the complete UTF-8 contents of a file. Read existing files first.',
    { path, content: { type: 'string' } },
    ['path', 'content'],
  ],
].map(([name, description, properties, required]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));

const visible = (name) =>
  name && name !== '.' && name !== '..' && name.toLowerCase() !== '.git' && !name.includes('\0');
async function call({ name, arguments: args }) {
  const list = name === 'list_files';
  const write = name === 'write_file';
  if (!list && !write && name !== 'read_file') throw Error();
  const relative = args.path ?? '.';
  if (typeof relative !== 'string' || isAbsolute(relative)) throw Error();
  const parts = list && relative === '.' ? [] : relative.split('/');
  if (!parts.every(visible)) throw Error();
  let dir = root;
  const leaf = list ? null : parts.pop();
  for (const segment of parts) {
    dir = join(dir, segment);
    if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== dir) throw Error();
  }
  if (list) {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => visible(e.name) && (e.isFile() || e.isDirectory()))
      .map((e) => e.name + (e.isDirectory() ? '/' : ''))
      .sort()
      .join('\n');
  }
  if (
    write &&
    (typeof args.content !== 'string' ||
      args.content.includes('\0') ||
      Buffer.byteLength(args.content) > limit)
  )
    throw Error();
  const file = join(dir, leaf);
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let handle;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > limit || (await realpath(file)) !== file)
      throw Error();
    handle = await open(file, flags | (write ? constants.O_RDWR : constants.O_RDONLY));
  } catch (e) {
    if (!write || e.code !== 'ENOENT') throw e;
    handle = await open(
      file,
      flags | constants.O_CREAT | constants.O_EXCL | constants.O_RDWR,
      0o600
    );
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > limit) throw Error();
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size || bytes.includes(0) || !isUtf8(bytes)) throw Error();
    if (!write) return bytes.toString();
    await handle.writeFile(args.content);
    await handle.truncate(Buffer.byteLength(args.content));
    return 'Saved ' + relative;
  } finally {
    await handle.close();
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    continue;
  }
  if (request?.id == null) continue;
  const { id, method, params } = request;
  const response = { jsonrpc: '2.0', id };
  if (method === 'initialize')
    response.result = {
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'veritas-checkout', version: '1.0.0' },
    };
  else if (method === 'ping') response.result = {};
  else if (method === 'tools/list') response.result = { tools };
  else if (method === 'tools/call') {
    try {
      response.result = { content: [{ type: 'text', text: await call(params) }] };
    } catch {
      response.result = {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Use a relative path to a regular UTF-8 file up to 512 KiB in the checkout. Links and Git metadata are unavailable.',
          },
        ],
      };
    }
  } else response.error = { code: -32601, message: 'Method not found' };
  console.log(JSON.stringify(response));
}
