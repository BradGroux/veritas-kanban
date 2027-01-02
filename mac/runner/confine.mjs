// Limits for code an assignment wrote: its tests, and Git in a checkout it could change.
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';

const inside = (path, folder) => path === folder || path.startsWith(folder + sep);

// Programs can live in the home folder, for example with a Node version manager.
// Open only that installation. When it shares the home folder or a folder directly
// in it with other files, open just the program and the libraries beside it.
function installation(command, searchPath, home) {
  const found = (isAbsolute(command) ? [command] : searchPath.split(':').map((dir) => join(dir, command)))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
      } catch {}
    });
  if (!found) throw Error('Could not start ' + command + '. Check installation.');
  const real = realpathSync(found);
  const root = dirname(dirname(real));
  const own = !inside(home, root) && dirname(root) !== home;
  return {
    files: [found, real],
    folders: dirname(real).endsWith(sep + 'bin') ? [own ? root : join(root, 'lib')] : [],
  };
}

export function confined(command, args, { base, home, searchPath, source }) {
  if (process.platform !== 'darwin') throw Error('The test check needs macOS.');
  const q = JSON.stringify;
  const account = realpathSync(home);
  const tools = [process.execPath, command].map((tool) => installation(tool, searchPath, account));
  const files = tools.flatMap((tool) => tool.files);
  const folders = [base, ...tools.flatMap((tool) => tool.folders)];
  const above = new Set();
  for (const path of [...files, ...folders])
    for (let dir = dirname(path); dir !== sep; dir = dirname(dir)) above.add(dir);
  // Later rules win. The launch and login services could start a program outside
  // these limits, so only the few services that ordinary programs need stay open.
  const profile = `(version 1)
(allow default)
(deny network*)
(deny appleevent-send)
(deny job-creation)
(deny mach-lookup)
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo" "com.apple.system.notification_center" "com.apple.system.logger" "com.apple.logd"))
(deny signal)
(allow signal (target same-sandbox))
(deny file-write*)
(deny file-read* ${['/Users', '/Volumes', '/private/tmp', '/private/var/folders', account, ...(source ? [source] : [])].map((dir) => `(subpath ${q(dir)})`).join(' ')})
(allow file-read-metadata ${[...above].map((dir) => `(literal ${q(dir)})`).join(' ')})
(allow file-read* ${files.map((file) => `(literal ${q(file)})`).join(' ')} ${folders.map((dir) => `(subpath ${q(dir)})`).join(' ')})
(allow file-write* (subpath ${q(base)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))`;
  return ['/usr/bin/sandbox-exec', ['-p', profile, command, ...args]];
}
