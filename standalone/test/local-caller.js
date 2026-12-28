import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export async function independentCaller(s, workspace, code, command, ...args) {
  const script = fileURLToPath(new URL('../../docs/v7/examples/task-caller.py', import.meta.url));
  const receiver = command === 'receive';
  const proc = spawn('python3', [
    receiver ? script.replace('task-caller.py', 'receive-event.py') : script,
    new URL(s.url).port,
    workspace,
    receiver ? s.dir + '/events.sqlite' : command,
    ...args,
  ]);
  proc.stdin.end(code + '\n');
  let out = '',
    errors = '';
  proc.stdout.on('data', (buf) => (out += buf));
  proc.stderr.on('data', (buf) => (errors += buf));
  const status = await new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', resolve);
  });
  if (status !== 0) throw Error(errors);
  return JSON.parse(out);
}
