import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { PiTransport } from './pi-rpc-run.js';

// Only accepts a process already launched by a trusted caller. Never forward
// diagnostic output or let an unterminated line grow without a limit.
export function piStdio(
  child: ChildProcessWithoutNullStreams
): PiTransport & { stopped: Promise<boolean> } {
  let resolveStop!: (confirmed: boolean) => void;
  const stopped = new Promise<boolean>((resolve) => {
    resolveStop = resolve;
  });
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let exited = false;
  child.once('close', () => {
    exited = true;
    clearTimeout(killTimer);
    clearTimeout(deadline);
    resolveStop(true);
  });
  let used = false;
  let sent = false;
  let closed = false;
  let disconnected = () => {};
  function disconnect() {
    if (!closed) disconnected();
  }
  child.on('error', disconnect);
  child.stdin.on('error', disconnect);
  child.stdout.on('error', disconnect);
  child.stderr.on('error', disconnect);
  child.stderr.resume();
  return {
    stopped,
    subscribe(line, onClose) {
      if (used || closed) throw new Error('Pi transport already used');
      used = true;
      disconnected = onClose;
      let pending = '';
      let bytes = 0;
      child.stdout.setEncoding('utf8');
      function data(chunk: string) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 8388608) return disconnect();
        pending += chunk;
        let end;
        while (!closed && (end = pending.indexOf('\n')) !== -1) {
          if (end > 1048576) return disconnect();
          const frame = pending.slice(0, end);
          pending = pending.slice(end + 1);
          line(frame);
        }
        if (pending.length > 1048576) disconnect();
      }
      child.stdout.on('data', data);
      child.stdout.once('end', disconnect);
      child.once('close', disconnect);
      return () => {
        child.stdout.off('data', data);
        disconnected = () => {};
      };
    },
    send(command) {
      if (!used || sent || closed) throw new Error('Pi transport unavailable');
      sent = true;
      child.stdin.write(JSON.stringify(command) + '\n');
    },
    close() {
      if (closed) return;
      closed = true;
      if (exited) return;
      deadline = setTimeout(() => resolveStop(false), 3500);
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1500);
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    },
  };
}
