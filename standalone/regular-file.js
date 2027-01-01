import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';

const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function checkFile(info, limit) {
  if (!info.isFile() || info.size > limit) throw Error('Choose a regular file within the size limit.');
}

// The worker and reviewer registries are synchronous. Check and read the same file.
export function readConfig(path, limit) {
  const fd = openSync(path, flags);
  try {
    checkFile(fstatSync(fd), limit);
    const bytes = readFileSync(fd);
    if (bytes.length > limit) throw Error('Configuration exceeds the size limit.');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export async function readRegular(path, limit = Infinity) {
  const file = await open(path, flags);
  try {
    checkFile(await file.stat(), limit);
    const bytes = await file.readFile();
    if (bytes.length > limit) throw Error('File exceeds the size limit.');
    return bytes;
  } finally {
    await file.close();
  }
}
