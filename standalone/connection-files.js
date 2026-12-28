import { check, digest } from './store.js';

// Keep only a fingerprint in the issuing session. Never copy bytes into jobs or backups.
export function connectionFiles(identity, board, policy, receipt, command, selection, previous) {
  const match = /^VK-(\d+)@(\d+)$/.exec(receipt?.result);
  const task = match && board.shared?.tasks.find((t) => t.id === Number(match[1]));
  check(
    receipt?.status === 'succeeded' &&
      task &&
      !task.bin &&
      String(task.p) === policy.project &&
      !board.shared.archived?.includes(task.p),
    'Open an active task from this connection.',
    409
  );
  const files = (task.sources || []).map(({ name, bytes }, index) => ({
    name,
    index,
    size: Buffer.byteLength(bytes, 'base64'),
    fingerprint: digest(JSON.stringify([task.id, index, name, bytes])),
  }));
  const key = receipt.id;
  identity.files ??= new Map();
  const allowed = identity.files.get(key);
  const current = files.find((f) => f.fingerprint === allowed);
  if (command === 'attachment') {
    check(current, 'No current file shared for this receipt.', 403);
    return { attachment: { name: current.name, bytes: task.sources[current.index].bytes } };
  }
  if (command === 'shareFile') {
    check(previous === (allowed ?? null), 'File access changed. Open this request again.', 409);
    check(
      files.some((f) => f.fingerprint === selection),
      'Files changed. Choose the file again.',
      409
    );
    identity.files.set(key, selection);
  }
  return { caller: policy.caller, task: task.id, files, shared: identity.files.get(key) ?? null };
}
